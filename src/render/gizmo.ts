import type { CameraState } from './gl-volume';

interface AxisHandle {
  label: string;
  dir: [number, number, number];
  color: string;
  yaw: number;
  pitch: number;
  screenX: number;
  screenY: number;
  depth: number;
}

/**
 * Compact interactive 3D anatomical orientation gizmo (R/L, S/I, A/P)
 * synced to the main 3D volume camera. Clicking any axis endpoint snaps the view.
 */
export class OrientationGizmo {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private onSnap: (yaw: number, pitch: number) => void;
  private handles: AxisHandle[] = [
    { label: 'L', dir: [1, 0, 0], color: '#d47a6a', yaw: Math.PI / 2, pitch: 0, screenX: 0, screenY: 0, depth: 0 },
    { label: 'R', dir: [-1, 0, 0], color: '#8f5950', yaw: -Math.PI / 2, pitch: 0, screenX: 0, screenY: 0, depth: 0 },
    { label: 'S', dir: [0, 1, 0], color: '#5b9bd5', yaw: 0, pitch: Math.PI * 0.49, screenX: 0, screenY: 0, depth: 0 },
    { label: 'I', dir: [0, -1, 0], color: '#3e6990', yaw: 0, pitch: -Math.PI * 0.49, screenX: 0, screenY: 0, depth: 0 },
    { label: 'A', dir: [0, 0, 1], color: '#63b083', yaw: 0, pitch: 0, screenX: 0, screenY: 0, depth: 0 },
    { label: 'P', dir: [0, 0, -1], color: '#427558', yaw: Math.PI, pitch: 0, screenX: 0, screenY: 0, depth: 0 },
  ];
  private hovered: AxisHandle | null = null;
  private lastCam: CameraState | null = null;

  constructor(canvas: HTMLCanvasElement, onSnap: (yaw: number, pitch: number) => void) {
    this.canvas = canvas;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('2D canvas unavailable for gizmo');
    this.ctx = ctx;
    this.onSnap = onSnap;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.canvas.width = Math.round(76 * dpr);
    this.canvas.height = Math.round(76 * dpr);

    this.canvas.addEventListener('pointermove', (e) => {
      const hit = this.hitTest(e);
      if (hit !== this.hovered) {
        this.hovered = hit;
        this.canvas.style.cursor = hit ? 'pointer' : 'default';
        if (this.lastCam) this.render(this.lastCam);
      }
    });

    this.canvas.addEventListener('pointerleave', () => {
      if (this.hovered) {
        this.hovered = null;
        if (this.lastCam) this.render(this.lastCam);
      }
    });

    this.canvas.addEventListener('click', (e) => {
      const hit = this.hitTest(e);
      if (hit) {
        this.onSnap(hit.yaw, hit.pitch);
      }
    });
  }

  private hitTest(e: MouseEvent): AxisHandle | null {
    const rect = this.canvas.getBoundingClientRect();
    const dpr = this.canvas.width / Math.max(1, rect.width);
    const x = (e.clientX - rect.left) * dpr;
    const y = (e.clientY - rect.top) * dpr;

    let best: AxisHandle | null = null;
    let bestDepth = -Infinity;
    const hitR = 11 * dpr;

    for (const h of this.handles) {
      const d = Math.hypot(x - h.screenX, y - h.screenY);
      if (d <= hitR && h.depth > bestDepth) {
        best = h;
        bestDepth = h.depth;
      }
    }
    return best;
  }

  render(cam: CameraState): void {
    this.lastCam = cam;
    const ctx = this.ctx;
    const w = this.canvas.width;
    const h = this.canvas.height;
    const dpr = w / 76;
    const cx = w * 0.5;
    const cy = h * 0.5;
    const r = 24 * dpr;

    ctx.clearRect(0, 0, w, h);

    // Subtle circular backing
    ctx.fillStyle = 'rgba(18, 21, 26, 0.72)';
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.08)';
    ctx.lineWidth = 1 * dpr;
    ctx.beginPath();
    ctx.arc(cx, cy, 35 * dpr, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    // Camera basis matching VolumeRenderer
    const cp = Math.cos(cam.pitch);
    const sp = Math.sin(cam.pitch);
    const sy = Math.sin(cam.yaw);
    const cyaw = Math.cos(cam.yaw);
    const dirToCam = [sy * cp, sp, cyaw * cp];
    const fwd = [-dirToCam[0], -dirToCam[1], -dirToCam[2]];
    // right = normalize(cross(fwd, worldUp[0,1,0])) = normalize([-fwd.z, 0, fwd.x])
    const rVec = [-fwd[2], 0, fwd[0]];
    const rLen = Math.hypot(rVec[0], rVec[1], rVec[2]) || 1;
    const right = [rVec[0] / rLen, rVec[1] / rLen, rVec[2] / rLen];
    const up = [
      right[1] * fwd[2] - right[2] * fwd[1],
      right[2] * fwd[0] - right[0] * fwd[2],
      right[0] * fwd[1] - right[1] * fwd[0],
    ];

    for (const handle of this.handles) {
      const [dx, dy, dz] = handle.dir;
      const sx = dx * right[0] + dy * right[1] + dz * right[2];
      const syProj = dx * up[0] + dy * up[1] + dz * up[2];
      const depth = dx * dirToCam[0] + dy * dirToCam[1] + dz * dirToCam[2];
      handle.screenX = cx + sx * r;
      handle.screenY = cy - syProj * r;
      handle.depth = depth;
    }

    // Painter's sort back to front
    const sorted = [...this.handles].sort((a, b) => a.depth - b.depth);

    for (const handle of sorted) {
      const isPositive = handle.label === 'L' || handle.label === 'S' || handle.label === 'A';
      const isHover = handle === this.hovered;

      // Axis stem
      ctx.strokeStyle = isPositive ? handle.color : 'rgba(255,255,255,0.18)';
      ctx.lineWidth = (isPositive ? 1.6 : 1.0) * dpr;
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.lineTo(handle.screenX, handle.screenY);
      ctx.stroke();

      // Endpoint disc
      const radius = (isHover ? 9.2 : isPositive ? 8.2 : 6.6) * dpr;
      ctx.beginPath();
      ctx.arc(handle.screenX, handle.screenY, radius, 0, Math.PI * 2);
      ctx.fillStyle = isHover ? '#edeff2' : handle.color;
      ctx.globalAlpha = handle.depth < -0.15 && !isHover ? 0.65 : 1.0;
      ctx.fill();

      ctx.font = `700 ${Math.round((isPositive ? 9.5 : 8.5) * dpr)}px -apple-system, BlinkMacSystemFont, system-ui, sans-serif`;
      ctx.fillStyle = isHover ? '#0c0e11' : '#0c0e11';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(handle.label, handle.screenX, handle.screenY + 0.5 * dpr);
      ctx.globalAlpha = 1.0;
    }
  }
}
