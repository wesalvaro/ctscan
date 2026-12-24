import type { VolumeData } from '../dicom/volume';
import {
  VOLUME_VERT_SRC,
  VOLUME_FRAG_SRC,
  GUIDE_VERT_SRC,
  GUIDE_FRAG_SRC,
} from './shaders';
import type { RenderMode } from './presets';

export interface CameraState {
  /** Azimuth angle in radians (0 = looking straight at Anterior face from +Z) */
  yaw: number;
  /** Elevation angle in radians */
  pitch: number;
  /** Distance from target in normalized world units */
  distance: number;
  /** Target offset in normalized world units */
  panX: number;
  panY: number;
  panZ: number;
}

export interface ClipState {
  /** Axial (Y: Bottom=0 .. Top=1) */
  axialMin: number;
  axialMax: number;
  /** Coronal (Z: Back=0 .. Front=1) */
  coronalMin: number;
  coronalMax: number;
  /** Sagittal (X: Right=0 .. Left=1) */
  sagittalMin: number;
  sagittalMax: number;
  /** Optional oblique slicing plane */
  obliqueEnabled: boolean;
  obliqueYawDeg: number;
  obliquePitchDeg: number;
  /** Offset along oblique plane normal in [-0.65 .. +0.65] */
  obliqueOffset: number;
  /** Render crisp CT cross-section on cut faces */
  showCutCap: boolean;
  /** Show subtle 3D cut-box wireframe guides */
  showGuides: boolean;
}

export interface RenderSettings {
  mode: RenderMode;
  shading: number;
  density: number;
  sliceWindow: number;
  sliceLevel: number;
  cutCapMinHu: number;
}

type Vec3 = [number, number, number];

function compileShader(gl: WebGL2RenderingContext, type: number, src: string): WebGLShader {
  const sh = gl.createShader(type);
  if (!sh) throw new Error('Failed to create WebGL shader');
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(sh) ?? 'unknown shader error';
    gl.deleteShader(sh);
    throw new Error(`Shader compile error: ${log}`);
  }
  return sh;
}

function linkProgram(
  gl: WebGL2RenderingContext,
  vertSrc: string,
  fragSrc: string
): WebGLProgram {
  const vs = compileShader(gl, gl.VERTEX_SHADER, vertSrc);
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, fragSrc);
  const prog = gl.createProgram();
  if (!prog) throw new Error('Failed to create WebGL program');
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    const log = gl.getProgramInfoLog(prog) ?? 'unknown link error';
    gl.deleteProgram(prog);
    throw new Error(`Program link error: ${log}`);
  }
  return prog;
}

function normalize(v: Vec3): Vec3 {
  const l = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
}

function cross(a: Vec3, b: Vec3): Vec3 {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

function mulMat3Vec3(m: Float32Array, v: Vec3): Vec3 {
  return [
    m[0] * v[0] + m[3] * v[1] + m[6] * v[2],
    m[1] * v[0] + m[4] * v[1] + m[7] * v[2],
    m[2] * v[0] + m[5] * v[1] + m[8] * v[2],
  ];
}

function buildViewProj(
  camPos: Vec3,
  right: Vec3,
  up: Vec3,
  forward: Vec3,
  fovRad: number,
  aspect: number
): Float32Array {
  const f = 1.0 / Math.tan(fovRad * 0.5);
  const near = 0.05;
  const far = 20.0;
  const nf = 1.0 / (near - far);

  // View matrix (column-major): camera looks along +forward, so -z_view = forward
  const zx = -forward[0], zy = -forward[1], zz = -forward[2];
  const tx = -(right[0] * camPos[0] + right[1] * camPos[1] + right[2] * camPos[2]);
  const ty = -(up[0] * camPos[0] + up[1] * camPos[1] + up[2] * camPos[2]);
  const tz = -(zx * camPos[0] + zy * camPos[1] + zz * camPos[2]);

  const v = [
    right[0], up[0], zx, 0,
    right[1], up[1], zy, 0,
    right[2], up[2], zz, 0,
    tx, ty, tz, 1,
  ];

  const p = [
    f / aspect, 0, 0, 0,
    0, f, 0, 0,
    0, 0, (far + near) * nf, -1,
    0, 0, 2 * far * near * nf, 0,
  ];

  // Multiply P * V (column-major)
  const out = new Float32Array(16);
  for (let col = 0; col < 4; col++) {
    for (let row = 0; row < 4; row++) {
      let sum = 0;
      for (let k = 0; k < 4; k++) {
        sum += p[k * 4 + row] * v[col * 4 + k];
      }
      out[col * 4 + row] = sum;
    }
  }
  return out;
}

export class VolumeRenderer {
  readonly canvas: HTMLCanvasElement;
  readonly gl: WebGL2RenderingContext;

  private volProg: WebGLProgram;
  private guideProg: WebGLProgram;
  private volumeTex: WebGLTexture | null = null;
  private tfTex: WebGLTexture;
  private emptyVao: WebGLVertexArrayObject;
  private guideVao: WebGLVertexArrayObject;
  private guideVbo: WebGLBuffer;

  private volume: VolumeData | null = null;
  private fovDeg = 34;

  // Uniform locations
  private uLoc: Record<string, WebGLUniformLocation | null> = {};
  private uGuideViewProj: WebGLUniformLocation | null;

  private camera: CameraState = {
    yaw: 0.34,
    pitch: 0.14,
    distance: 1.95,
    panX: 0,
    panY: 0,
    panZ: 0,
  };

  private clip: ClipState = {
    axialMin: 0,
    axialMax: 1,
    coronalMin: 0,
    coronalMax: 1,
    sagittalMin: 0,
    sagittalMax: 1,
    obliqueEnabled: false,
    obliqueYawDeg: 35,
    obliquePitchDeg: 15,
    obliqueOffset: 0,
    showCutCap: true,
    showGuides: true,
  };

  private settings: RenderSettings = {
    mode: 'dvr',
    shading: 0.85,
    density: 1.0,
    sliceWindow: 2500,
    sliceLevel: 500,
    cutCapMinHu: -500,
  };

  private rafId: number | null = null;
  private refineTimer: number | null = null;
  private isInteracting = false;
  private onCameraChange?: (cam: CameraState) => void;

  constructor(canvas: HTMLCanvasElement, onCameraChange?: (cam: CameraState) => void) {
    this.canvas = canvas;
    this.onCameraChange = onCameraChange;

    const gl = canvas.getContext('webgl2', {
      alpha: false,
      antialias: true,
      preserveDrawingBuffer: true,
      powerPreference: 'high-performance',
    });
    if (!gl) {
      throw new Error('WebGL2 is required for 3D volume rendering, but is unavailable in this browser.');
    }
    this.gl = gl;

    this.volProg = linkProgram(gl, VOLUME_VERT_SRC, VOLUME_FRAG_SRC);
    this.guideProg = linkProgram(gl, GUIDE_VERT_SRC, GUIDE_FRAG_SRC);

    const names = [
      'uVolume',
      'uTransferFunc',
      'uCamPos',
      'uCamRight',
      'uCamUp',
      'uCamForward',
      'uTanHalfFov',
      'uAspect',
      'uBoxHalf',
      'uWorldToTex',
      'uGradStepTexX',
      'uGradStepTexY',
      'uGradStepTexZ',
      'uTfMin',
      'uTfMax',
      'uClipMin',
      'uClipMax',
      'uPlaneEnabled',
      'uPlaneNormal',
      'uPlaneOffset',
      'uShowCutCap',
      'uSliceWindow',
      'uSliceLevel',
      'uCutCapMinHu',
      'uRenderMode',
      'uSteps',
      'uShading',
      'uDensity',
      'uLightDir',
      'uFillDir',
    ];
    for (const n of names) {
      this.uLoc[n] = gl.getUniformLocation(this.volProg, n);
    }
    this.uGuideViewProj = gl.getUniformLocation(this.guideProg, 'uViewProj');

    const emptyVao = gl.createVertexArray();
    const guideVao = gl.createVertexArray();
    const guideVbo = gl.createBuffer();
    const tfTex = gl.createTexture();
    if (!emptyVao || !guideVao || !guideVbo || !tfTex) {
      throw new Error('Failed to initialize WebGL buffers');
    }
    this.emptyVao = emptyVao;
    this.guideVao = guideVao;
    this.guideVbo = guideVbo;
    this.tfTex = tfTex;

    gl.bindVertexArray(this.guideVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.guideVbo);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 28, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 28, 12);
    gl.bindVertexArray(null);

    this.setupPointerControls();
  }

  getCamera(): CameraState {
    return { ...this.camera };
  }

  setCamera(partial: Partial<CameraState>, interactive = false): void {
    Object.assign(this.camera, partial);
    this.camera.pitch = Math.max(-Math.PI * 0.495, Math.min(Math.PI * 0.495, this.camera.pitch));
    this.camera.distance = Math.max(0.55, Math.min(5.0, this.camera.distance));
    this.onCameraChange?.(this.getCamera());
    this.requestRender(interactive);
  }

  resetCamera(): void {
    this.setCamera({
      yaw: 0.34,
      pitch: 0.14,
      distance: 1.95,
      panX: 0,
      panY: 0,
      panZ: 0,
    });
  }

  setClip(partial: Partial<ClipState>, interactive = false): void {
    Object.assign(this.clip, partial);
    this.requestRender(interactive);
  }

  getClip(): ClipState {
    return { ...this.clip };
  }

  setSettings(partial: Partial<RenderSettings>, interactive = false): void {
    Object.assign(this.settings, partial);
    this.requestRender(interactive);
  }

  setTransferFunctionLUT(lut: Uint8Array): void {
    const gl = this.gl;
    const width = lut.byteLength / 4;
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.tfTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, width, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, lut);
    this.requestRender(false);
  }

  setVolume(vol: VolumeData): void {
    const gl = this.gl;
    this.volume = vol;

    if (this.volumeTex) {
      gl.deleteTexture(this.volumeTex);
    }
    const tex = gl.createTexture();
    if (!tex) throw new Error('Failed to create 3D volume texture');
    this.volumeTex = tex;

    const [W, H, D] = vol.dims;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_3D, tex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_R, gl.CLAMP_TO_EDGE);

    // Core WebGL2 R16F supports hardware trilinear filtering natively
    gl.texImage3D(
      gl.TEXTURE_3D,
      0,
      gl.R16F,
      W,
      H,
      D,
      0,
      gl.RED,
      gl.HALF_FLOAT,
      vol.halfFloatData
    );

    this.requestRender(false);
  }

  resize(): void {
    const rect = this.canvas.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(2, Math.floor(rect.width * dpr));
    const h = Math.max(2, Math.floor(rect.height * dpr));
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
      this.requestRender(false);
    }
  }

  requestRender(interactive = false): void {
    this.isInteracting = interactive;
    if (this.refineTimer !== null) {
      window.clearTimeout(this.refineTimer);
      this.refineTimer = null;
    }
    if (interactive) {
      this.refineTimer = window.setTimeout(() => {
        this.refineTimer = null;
        this.isInteracting = false;
        this.scheduleFrame();
      }, 140);
    }
    this.scheduleFrame();
  }

  private scheduleFrame(): void {
    if (this.rafId !== null) return;
    this.rafId = window.requestAnimationFrame(() => {
      this.rafId = null;
      this.render();
    });
  }

  private computeCameraBasis(): {
    camPos: Vec3;
    right: Vec3;
    up: Vec3;
    forward: Vec3;
  } {
    const { yaw, pitch, distance, panX, panY, panZ } = this.camera;
    const cp = Math.cos(pitch);
    const sp = Math.sin(pitch);
    const sy = Math.sin(yaw);
    const cy = Math.cos(yaw);

    // Orbit camera around target; yaw=0, pitch=0 places camera at (0, 0, +distance) facing Anterior (+Z)
    const dirToCam: Vec3 = [sy * cp, sp, cy * cp];
    const target: Vec3 = [panX, panY, panZ];
    const camPos: Vec3 = [
      target[0] + dirToCam[0] * distance,
      target[1] + dirToCam[1] * distance,
      target[2] + dirToCam[2] * distance,
    ];

    const forward = normalize([-dirToCam[0], -dirToCam[1], -dirToCam[2]]);
    const worldUp: Vec3 = [0, 1, 0];
    const right = normalize(cross(forward, worldUp));
    const up = normalize(cross(right, forward));

    return { camPos, right, up, forward };
  }

  private getObliqueNormal(): Vec3 {
    const yaw = (this.clip.obliqueYawDeg * Math.PI) / 180;
    const pitch = (this.clip.obliquePitchDeg * Math.PI) / 180;
    return normalize([
      Math.sin(yaw) * Math.cos(pitch),
      Math.sin(pitch),
      Math.cos(yaw) * Math.cos(pitch),
    ]);
  }

  private render(): void {
    const gl = this.gl;
    const vol = this.volume;
    if (!vol || !this.volumeTex) return;

    const width = this.canvas.width;
    const height = this.canvas.height;
    if (width < 2 || height < 2) return;

    gl.viewport(0, 0, width, height);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);

    const { camPos, right, up, forward } = this.computeCameraBasis();
    const fovRad = (this.fovDeg * Math.PI) / 180;
    const baseTanHalfFov = Math.tan(fovRad * 0.5);
    const aspect = width / height;
    // Widen vertical FOV on narrow portrait viewports so the full head stays framed
    const tanHalfFov = aspect < 1.0 ? baseTanHalfFov / Math.max(0.52, aspect) : baseTanHalfFov;
    const effectiveFovRad = 2.0 * Math.atan(tanHalfFov);

    // Studio key light slightly upper-right of viewer, cool fill light lower-left
    const lightDir = normalize([
      -forward[0] * 0.72 + right[0] * 0.48 + up[0] * 0.52,
      -forward[1] * 0.72 + right[1] * 0.48 + up[1] * 0.52,
      -forward[2] * 0.72 + right[2] * 0.48 + up[2] * 0.52,
    ]);
    const fillDir = normalize([
      -forward[0] * 0.35 - right[0] * 0.78 - up[0] * 0.32,
      -forward[1] * 0.35 - right[1] * 0.78 - up[1] * 0.32,
      -forward[2] * 0.35 - right[2] * 0.78 - up[2] * 0.32,
    ]);

    // Precompute world-space gradient steps in texture coordinates
    const gs = vol.gradStepWorld;
    const gradTexX = mulMat3Vec3(vol.worldToTex, [gs, 0, 0]);
    const gradTexY = mulMat3Vec3(vol.worldToTex, [0, gs, 0]);
    const gradTexZ = mulMat3Vec3(vol.worldToTex, [0, 0, gs]);

    gl.useProgram(this.volProg);
    gl.bindVertexArray(this.emptyVao);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_3D, this.volumeTex);
    gl.uniform1i(this.uLoc.uVolume, 0);

    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.tfTex);
    gl.uniform1i(this.uLoc.uTransferFunc, 1);

    gl.uniform3fv(this.uLoc.uCamPos, camPos);
    gl.uniform3fv(this.uLoc.uCamRight, right);
    gl.uniform3fv(this.uLoc.uCamUp, up);
    gl.uniform3fv(this.uLoc.uCamForward, forward);
    gl.uniform1f(this.uLoc.uTanHalfFov, tanHalfFov);
    gl.uniform1f(this.uLoc.uAspect, aspect);

    gl.uniform3fv(this.uLoc.uBoxHalf, vol.boxHalf);
    gl.uniformMatrix3fv(this.uLoc.uWorldToTex, false, vol.worldToTex);
    gl.uniform3fv(this.uLoc.uGradStepTexX, gradTexX);
    gl.uniform3fv(this.uLoc.uGradStepTexY, gradTexY);
    gl.uniform3fv(this.uLoc.uGradStepTexZ, gradTexZ);
    gl.uniform1f(this.uLoc.uTfMin, vol.tfMin);
    gl.uniform1f(this.uLoc.uTfMax, vol.tfMax);

    gl.uniform3f(
      this.uLoc.uClipMin,
      this.clip.sagittalMin,
      this.clip.axialMin,
      this.clip.coronalMin
    );
    gl.uniform3f(
      this.uLoc.uClipMax,
      this.clip.sagittalMax,
      this.clip.axialMax,
      this.clip.coronalMax
    );

    const obliqueNormal = this.getObliqueNormal();
    gl.uniform1i(this.uLoc.uPlaneEnabled, this.clip.obliqueEnabled ? 1 : 0);
    gl.uniform3fv(this.uLoc.uPlaneNormal, obliqueNormal);
    gl.uniform1f(this.uLoc.uPlaneOffset, this.clip.obliqueOffset);

    gl.uniform1i(this.uLoc.uShowCutCap, this.clip.showCutCap ? 1 : 0);
    gl.uniform1f(this.uLoc.uSliceWindow, this.settings.sliceWindow);
    gl.uniform1f(this.uLoc.uSliceLevel, this.settings.sliceLevel);
    gl.uniform1f(this.uLoc.uCutCapMinHu, this.settings.cutCapMinHu);

    const modeInt =
      this.settings.mode === 'dvr' ? 0 : this.settings.mode === 'mip' ? 1 : 2;
    gl.uniform1i(this.uLoc.uRenderMode, modeInt);
    gl.uniform1i(this.uLoc.uSteps, this.isInteracting ? 210 : 480);
    gl.uniform1f(this.uLoc.uShading, this.settings.shading);
    gl.uniform1f(this.uLoc.uDensity, this.settings.density);
    gl.uniform3fv(this.uLoc.uLightDir, lightDir);
    gl.uniform3fv(this.uLoc.uFillDir, fillDir);

    gl.drawArrays(gl.TRIANGLES, 0, 3);

    // Draw subtle 3D slicing wireframe overlay when any cut plane is active
    if (this.clip.showGuides) {
      this.renderGuides(camPos, right, up, forward, effectiveFovRad, aspect, vol.boxHalf);
    }
  }

  private renderGuides(
    camPos: Vec3,
    right: Vec3,
    up: Vec3,
    forward: Vec3,
    fovRad: number,
    aspect: number,
    bh: [number, number, number]
  ): void {
    const gl = this.gl;
    const c = this.clip;

    const anyCut =
      c.axialMin > 0.002 ||
      c.axialMax < 0.998 ||
      c.coronalMin > 0.002 ||
      c.coronalMax < 0.998 ||
      c.sagittalMin > 0.002 ||
      c.sagittalMax < 0.998 ||
      c.obliqueEnabled;

    if (!anyCut) return;

    const x0 = -bh[0] + 2 * bh[0] * c.sagittalMin;
    const x1 = -bh[0] + 2 * bh[0] * c.sagittalMax;
    const y0 = -bh[1] + 2 * bh[1] * c.axialMin;
    const y1 = -bh[1] + 2 * bh[1] * c.axialMax;
    const z0 = -bh[2] + 2 * bh[2] * c.coronalMin;
    const z1 = -bh[2] + 2 * bh[2] * c.coronalMax;

    const verts: number[] = [];
    const pushLine = (a: Vec3, b: Vec3, col: [number, number, number, number]) => {
      verts.push(a[0], a[1], a[2], col[0], col[1], col[2], col[3]);
      verts.push(b[0], b[1], b[2], col[0], col[1], col[2], col[3]);
    };

    const pushRect = (
      p0: Vec3,
      p1: Vec3,
      p2: Vec3,
      p3: Vec3,
      col: [number, number, number, number]
    ) => {
      pushLine(p0, p1, col);
      pushLine(p1, p2, col);
      pushLine(p2, p3, col);
      pushLine(p3, p0, col);
    };

    // Subtle full volume reference corners (very faint)
    const faint: [number, number, number, number] = [1, 1, 1, 0.09];
    pushRect([-bh[0], -bh[1], -bh[2]], [bh[0], -bh[1], -bh[2]], [bh[0], -bh[1], bh[2]], [-bh[0], -bh[1], bh[2]], faint);
    pushRect([-bh[0], bh[1], -bh[2]], [bh[0], bh[1], -bh[2]], [bh[0], bh[1], bh[2]], [-bh[0], bh[1], bh[2]], faint);
    pushLine([-bh[0], -bh[1], -bh[2]], [-bh[0], bh[1], -bh[2]], faint);
    pushLine([bh[0], -bh[1], -bh[2]], [bh[0], bh[1], -bh[2]], faint);
    pushLine([bh[0], -bh[1], bh[2]], [bh[0], bh[1], bh[2]], faint);
    pushLine([-bh[0], -bh[1], bh[2]], [-bh[0], bh[1], bh[2]], faint);

    // Highlight active cut planes in muted anatomical axis colors
    const axialCol: [number, number, number, number] = [0.36, 0.61, 0.84, 0.55];
    const coronalCol: [number, number, number, number] = [0.39, 0.69, 0.51, 0.55];
    const sagittalCol: [number, number, number, number] = [0.83, 0.48, 0.42, 0.55];

    if (c.axialMax < 0.998) {
      pushRect([x0, y1, z0], [x1, y1, z0], [x1, y1, z1], [x0, y1, z1], axialCol);
    }
    if (c.axialMin > 0.002) {
      pushRect([x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1], axialCol);
    }
    if (c.coronalMax < 0.998) {
      pushRect([x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1], coronalCol);
    }
    if (c.coronalMin > 0.002) {
      pushRect([x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0], coronalCol);
    }
    if (c.sagittalMax < 0.998) {
      pushRect([x1, y0, z0], [x1, y0, z1], [x1, y1, z1], [x1, y1, z0], sagittalCol);
    }
    if (c.sagittalMin > 0.002) {
      pushRect([x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0], sagittalCol);
    }

    if (c.obliqueEnabled) {
      const n = this.getObliqueNormal();
      const ref: Vec3 = Math.abs(n[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
      const u = normalize(cross(ref, n));
      const v = normalize(cross(n, u));
      const r = 0.58;
      const center: Vec3 = [n[0] * c.obliqueOffset, n[1] * c.obliqueOffset, n[2] * c.obliqueOffset];
      const obCol: [number, number, number, number] = [0.85, 0.61, 0.26, 0.68];
      const pt = (su: number, sv: number): Vec3 => [
        center[0] + u[0] * su + v[0] * sv,
        center[1] + u[1] * su + v[1] * sv,
        center[2] + u[2] * su + v[2] * sv,
      ];
      pushRect(pt(-r, -r), pt(r, -r), pt(r, r), pt(-r, r), obCol);
    }

    if (verts.length === 0) return;

    const viewProj = buildViewProj(camPos, right, up, forward, fovRad, aspect);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.useProgram(this.guideProg);
    gl.uniformMatrix4fv(this.uGuideViewProj, false, viewProj);

    gl.bindVertexArray(this.guideVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.guideVbo);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(verts), gl.DYNAMIC_DRAW);
    gl.drawArrays(gl.LINES, 0, verts.length / 7);
    gl.bindVertexArray(null);
    gl.disable(gl.BLEND);
  }

  private setupPointerControls(): void {
    const pointers = new Map<number, { x: number; y: number }>();
    let dragMode: 'orbit' | 'pan' = 'orbit';
    let lastSingleX = 0;
    let lastSingleY = 0;
    let lastPinchDist = 0;
    let lastPinchMidX = 0;
    let lastPinchMidY = 0;

    this.canvas.addEventListener('contextmenu', (e) => e.preventDefault());

    const getPinchMetrics = () => {
      const pts = Array.from(pointers.values());
      const a = pts[0];
      const b = pts[1];
      return {
        dist: Math.max(1, Math.hypot(b.x - a.x, b.y - a.y)),
        midX: (a.x + b.x) * 0.5,
        midY: (a.y + b.y) * 0.5,
      };
    };

    this.canvas.addEventListener('pointerdown', (e) => {
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      try {
        this.canvas.setPointerCapture(e.pointerId);
      } catch {
        // Ignore if capture is unsupported
      }

      if (pointers.size === 1) {
        dragMode = e.button === 2 || e.shiftKey ? 'pan' : 'orbit';
        lastSingleX = e.clientX;
        lastSingleY = e.clientY;
        this.canvas.style.cursor = dragMode === 'pan' ? 'move' : 'grabbing';
      } else if (pointers.size === 2) {
        const m = getPinchMetrics();
        lastPinchDist = m.dist;
        lastPinchMidX = m.midX;
        lastPinchMidY = m.midY;
      }
    });

    this.canvas.addEventListener('pointermove', (e) => {
      if (!pointers.has(e.pointerId)) return;
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

      if (pointers.size >= 2) {
        const m = getPinchMetrics();
        const scaleRatio = lastPinchDist / m.dist;
        const dx = m.midX - lastPinchMidX;
        const dy = m.midY - lastPinchMidY;
        lastPinchDist = m.dist;
        lastPinchMidX = m.midX;
        lastPinchMidY = m.midY;

        const { right, up } = this.computeCameraBasis();
        const panScale = this.camera.distance * 0.0016;
        this.setCamera(
          {
            distance: this.camera.distance * scaleRatio,
            panX: this.camera.panX - right[0] * dx * panScale + up[0] * dy * panScale,
            panY: this.camera.panY - right[1] * dx * panScale + up[1] * dy * panScale,
            panZ: this.camera.panZ - right[2] * dx * panScale + up[2] * dy * panScale,
          },
          true
        );
        return;
      }

      const dx = e.clientX - lastSingleX;
      const dy = e.clientY - lastSingleY;
      lastSingleX = e.clientX;
      lastSingleY = e.clientY;

      if (dragMode === 'orbit') {
        this.setCamera(
          {
            yaw: this.camera.yaw - dx * 0.0075,
            pitch: this.camera.pitch + dy * 0.0075,
          },
          true
        );
      } else {
        const { right, up } = this.computeCameraBasis();
        const scale = this.camera.distance * 0.0014;
        this.setCamera(
          {
            panX: this.camera.panX - right[0] * dx * scale + up[0] * dy * scale,
            panY: this.camera.panY - right[1] * dx * scale + up[1] * dy * scale,
            panZ: this.camera.panZ - right[2] * dx * scale + up[2] * dy * scale,
          },
          true
        );
      }
    });

    const endPointer = (e: PointerEvent) => {
      if (!pointers.has(e.pointerId)) return;
      pointers.delete(e.pointerId);
      if (pointers.size === 1) {
        // Seamless transition back to single-finger orbit with zero jump
        const [rem] = Array.from(pointers.values());
        lastSingleX = rem.x;
        lastSingleY = rem.y;
        dragMode = 'orbit';
      } else if (pointers.size === 0) {
        this.canvas.style.cursor = 'grab';
        this.requestRender(false);
      }
    };

    this.canvas.addEventListener('pointerup', endPointer);
    this.canvas.addEventListener('pointercancel', endPointer);

    this.canvas.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        const zoomFactor = Math.exp(e.deltaY * 0.0011);
        this.setCamera({ distance: this.camera.distance * zoomFactor }, true);
      },
      { passive: false }
    );

    this.canvas.addEventListener('dblclick', () => {
      this.resetCamera();
    });
  }
}
