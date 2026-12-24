export const VOLUME_VERT_SRC = `#version 300 es
precision highp float;

out vec2 vUv;

void main() {
  // Fullscreen triangle covering clip space [-1, 1]
  vec2 pos = vec2(
    (gl_VertexID == 1) ? 3.0 : -1.0,
    (gl_VertexID == 2) ? 3.0 : -1.0
  );
  vUv = pos * 0.5 + 0.5;
  gl_Position = vec4(pos, 0.0, 1.0);
}
`;

export const VOLUME_FRAG_SRC = `#version 300 es
precision highp float;
precision highp sampler3D;

in vec2 vUv;
out vec4 fragColor;

uniform sampler3D uVolume;
uniform sampler2D uTransferFunc;

// Camera basis in normalized anatomical world space
uniform vec3 uCamPos;
uniform vec3 uCamRight;
uniform vec3 uCamUp;
uniform vec3 uCamForward;
uniform float uTanHalfFov;
uniform float uAspect;

// Volume transform & bounds
uniform vec3 uBoxHalf;
uniform mat3 uWorldToTex;
uniform vec3 uGradStepTexX;
uniform vec3 uGradStepTexY;
uniform vec3 uGradStepTexZ;
uniform float uTfMin;
uniform float uTfMax;

// Slicing controls
uniform vec3 uClipMin; // [0..1] across [-boxHalf..+boxHalf]
uniform vec3 uClipMax; // [0..1]
uniform int uPlaneEnabled;
uniform vec3 uPlaneNormal;
uniform float uPlaneOffset;

// Cut-face CT cross-section cap
uniform int uShowCutCap;
uniform float uSliceWindow;
uniform float uSliceLevel;
uniform float uCutCapMinHu;

// Rendering controls
uniform int uRenderMode; // 0 = DVR, 1 = MIP, 2 = X-Ray
uniform int uSteps;
uniform float uShading;
uniform float uDensity;
uniform vec3 uLightDir;
uniform vec3 uFillDir;

// Interleaved Gradient Noise to eliminate ray-marching wood-grain banding
float ign(vec2 p) {
  return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715))));
}

bool inUnitCube(vec3 t) {
  return t.x >= 0.0 && t.x <= 1.0 &&
         t.y >= 0.0 && t.y <= 1.0 &&
         t.z >= 0.0 && t.z <= 1.0;
}

void main() {
  // Subtle studio radial vignette background
  vec2 centered = vUv - 0.5;
  float vign = clamp(1.0 - dot(centered, centered) * 1.15, 0.0, 1.0);
  vec3 bgCol = mix(vec3(0.045, 0.051, 0.062), vec3(0.088, 0.098, 0.116), vign);

  vec2 ndc = vUv * 2.0 - 1.0;
  vec3 ro = uCamPos;
  vec3 rd = normalize(
    uCamForward +
    ndc.x * uAspect * uTanHalfFov * uCamRight +
    ndc.y * uTanHalfFov * uCamUp
  );

  // Active clipped world-space bounding box
  vec3 bMin = mix(-uBoxHalf, uBoxHalf, uClipMin);
  vec3 bMax = mix(-uBoxHalf, uBoxHalf, uClipMax);

  vec3 invRd = 1.0 / mix(rd, vec3(1e-8), lessThan(abs(rd), vec3(1e-8)));
  vec3 t0s = (bMin - ro) * invRd;
  vec3 t1s = (bMax - ro) * invRd;
  vec3 tSm = min(t0s, t1s);
  vec3 tLg = max(t0s, t1s);

  float tNear = max(max(tSm.x, tSm.y), tSm.z);
  float tFar = min(min(tLg.x, tLg.y), tLg.z);

  if (tFar <= max(tNear, 0.0)) {
    fragColor = vec4(bgCol, 1.0);
    return;
  }

  // Determine which face of the clip box the ray entered through
  bool enteredActiveCut = false;
  vec3 cutNormal = vec3(0.0, 1.0, 0.0);
  if (tNear > 0.0) {
    if (tSm.x >= tSm.y && tSm.x >= tSm.z) {
      bool isMinFace = rd.x > 0.0;
      enteredActiveCut = isMinFace ? (uClipMin.x > 0.002) : (uClipMax.x < 0.998);
      cutNormal = isMinFace ? vec3(-1.0, 0.0, 0.0) : vec3(1.0, 0.0, 0.0);
    } else if (tSm.y >= tSm.x && tSm.y >= tSm.z) {
      bool isMinFace = rd.y > 0.0;
      enteredActiveCut = isMinFace ? (uClipMin.y > 0.002) : (uClipMax.y < 0.998);
      cutNormal = isMinFace ? vec3(0.0, -1.0, 0.0) : vec3(0.0, 1.0, 0.0);
    } else {
      bool isMinFace = rd.z > 0.0;
      enteredActiveCut = isMinFace ? (uClipMin.z > 0.002) : (uClipMax.z < 0.998);
      cutNormal = isMinFace ? vec3(0.0, 0.0, -1.0) : vec3(0.0, 0.0, 1.0);
    }
  }

  // Optional arbitrary oblique clipping plane: keeps dot(p, uPlaneNormal) <= uPlaneOffset
  if (uPlaneEnabled == 1) {
    float denom = dot(rd, uPlaneNormal);
    float num = uPlaneOffset - dot(ro, uPlaneNormal);
    if (abs(denom) < 1e-6) {
      if (num < 0.0) {
        fragColor = vec4(bgCol, 1.0);
        return;
      }
    } else {
      float tPlane = num / denom;
      if (denom > 0.0) {
        tFar = min(tFar, tPlane);
      } else {
        if (tPlane > tNear) {
          tNear = tPlane;
          enteredActiveCut = true;
          cutNormal = uPlaneNormal;
        }
      }
    }
  }

  tNear = max(tNear, 0.0);
  if (tNear >= tFar) {
    fragColor = vec4(bgCol, 1.0);
    return;
  }

  vec3 accumRgb = vec3(0.0);
  float accumAlpha = 0.0;

  // Render crisp diagnostic CT grayscale cross-section directly on active cut face
  if (uShowCutCap == 1 && enteredActiveCut && uRenderMode == 0) {
    vec3 pEntry = ro + (tNear + 0.0005) * rd;
    vec3 texEntry = uWorldToTex * pEntry + vec3(0.5);
    if (inUnitCube(texEntry)) {
      float huEntry = texture(uVolume, texEntry).r;
      float capMask = smoothstep(uCutCapMinHu - 20.0, uCutCapMinHu + 45.0, huEntry);
      if (capMask > 0.005) {
        float wMin = uSliceLevel - 0.5 * uSliceWindow;
        float gray = clamp((huEntry - wMin) / max(1.0, uSliceWindow), 0.0, 1.0);
        // Subtle directional cue on cut plane while preserving crisp diagnostic CT contrast
        float faceLight = 0.90 + 0.10 * abs(dot(normalize(cutNormal), uLightDir));
        vec3 capCol = vec3(max(gray, 0.06)) * faceLight;
        float capAlpha = capMask * 0.985;
        accumRgb += capCol * capAlpha;
        accumAlpha += capAlpha;
      }
    }
  }

  float tfInvSpan = 1.0 / max(1e-4, uTfMax - uTfMin);
  float stepSize = 1.15 / float(max(uSteps, 32));
  float jitter = ign(gl_FragCoord.xy) * stepSize;

  // Pre-transform ray start and step vector into texture space (eliminates mat3 mul in loop)
  vec3 pStart = ro + (tNear + jitter) * rd;
  vec3 texPos = uWorldToTex * pStart + vec3(0.5);
  vec3 texStep = uWorldToTex * (rd * stepSize);
  vec3 viewDir = -rd;
  vec3 halfKey = normalize(uLightDir + viewDir);

  int maxLoop = min(uSteps + 16, 768);
  float t = tNear + jitter;

  if (uRenderMode == 0) {
    // Direct Volume Rendering (DVR) with isotropic world-space gradient shading
    float opacityExpScale = stepSize * 150.0;
    for (int i = 0; i < 768; i++) {
      if (i >= maxLoop || t > tFar || accumAlpha > 0.985) break;

      if (inUnitCube(texPos)) {
        float hu = texture(uVolume, texPos).r;
        float tfCoord = clamp((hu - uTfMin) * tfInvSpan, 0.0, 1.0);
        vec4 tf = texture(uTransferFunc, vec2(tfCoord, 0.5));

        if (tf.a > 0.002) {
          float a = 1.0 - pow(max(0.0, 1.0 - tf.a), opacityExpScale);
          vec3 col = tf.rgb;

          if (uShading > 0.01) {
            vec3 grad = vec3(
              texture(uVolume, texPos + uGradStepTexX).r - texture(uVolume, texPos - uGradStepTexX).r,
              texture(uVolume, texPos + uGradStepTexY).r - texture(uVolume, texPos - uGradStepTexY).r,
              texture(uVolume, texPos + uGradStepTexZ).r - texture(uVolume, texPos - uGradStepTexZ).r
            );
            float gMag = length(grad);
            float shadeWeight = uShading * smoothstep(12.0, 140.0, gMag);

            if (shadeWeight > 0.005) {
              vec3 N = -grad / max(gMag, 1e-5);
              // Flip normal if viewing interior/back surface so hollow cavities are lit too
              if (dot(N, viewDir) < 0.0) N = -N;

              float diffKey = max(dot(N, uLightDir), 0.0);
              float diffFill = max(dot(N, uFillDir), 0.0);
              float spec = pow(max(dot(N, halfKey), 0.0), 34.0);
              float rim = pow(1.0 - clamp(dot(N, viewDir), 0.0, 1.0), 2.8);

              vec3 lit =
                col * (0.24 + 0.78 * diffKey * vec3(1.0, 0.98, 0.94) + 0.30 * diffFill * vec3(0.72, 0.82, 0.96)) +
                vec3(0.30, 0.29, 0.27) * spec +
                vec3(0.14, 0.16, 0.19) * rim;

              col = mix(col, lit, shadeWeight);
            }
          }

          accumRgb += (1.0 - accumAlpha) * col * a;
          accumAlpha += (1.0 - accumAlpha) * a;
        }
      }

      texPos += texStep;
      t += stepSize;
    }
  } else if (uRenderMode == 1) {
    // Maximum Intensity Projection (MIP)
    float maxHu = uTfMin;
    bool hitAny = false;
    for (int i = 0; i < 768; i++) {
      if (i >= maxLoop || t > tFar) break;
      if (inUnitCube(texPos)) {
        float hu = texture(uVolume, texPos).r;
        if (hu > maxHu) {
          maxHu = hu;
          hitAny = true;
        }
      }
      texPos += texStep;
      t += stepSize;
    }
    if (hitAny) {
      float tfCoord = clamp((maxHu - uTfMin) * tfInvSpan, 0.0, 1.0);
      vec4 tf = texture(uTransferFunc, vec2(tfCoord, 0.5));
      accumRgb = tf.rgb * tf.a;
      accumAlpha = tf.a;
    }
  } else {
    // X-Ray / Digitally Reconstructed Radiograph (DRR)
    float integral = 0.0;
    for (int i = 0; i < 768; i++) {
      if (i >= maxLoop || t > tFar) break;
      if (inUnitCube(texPos)) {
        float hu = texture(uVolume, texPos).r;
        float atten = clamp((hu - uTfMin) * tfInvSpan, 0.0, 1.0);
        // Emphasize tissue & bone attenuation over empty air
        atten = max(0.0, atten - 0.06) * 1.15;
        integral += atten * atten * stepSize * 4.5 * uDensity;
      }
      texPos += texStep;
      t += stepSize;
    }
    float lum = 1.0 - exp(-integral * 1.85);
    accumRgb = vec3(lum * 0.96, lum * 0.98, lum);
    accumAlpha = clamp(lum * 1.25, 0.0, 1.0);
  }

  vec3 finalCol = accumRgb + (1.0 - accumAlpha) * bgCol;
  // Mild filmic roll-off so highlights on dense enamel/bone never clip harshly
  finalCol = finalCol / (1.0 + finalCol * 0.12);
  fragColor = vec4(finalCol, 1.0);
}
`;

export const GUIDE_VERT_SRC = `#version 300 es
precision highp float;

layout(location = 0) in vec3 aPos;
layout(location = 1) in vec4 aColor;

uniform mat4 uViewProj;
out vec4 vColor;

void main() {
  vColor = aColor;
  gl_Position = uViewProj * vec4(aPos, 1.0);
}
`;

export const GUIDE_FRAG_SRC = `#version 300 es
precision highp float;

in vec4 vColor;
out vec4 fragColor;

void main() {
  fragColor = vColor;
}
`;
