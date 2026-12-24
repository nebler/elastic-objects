// Tiny canvas time-series chart. Both panes share a y-scale (passed in), so
// plain and elastic are visually comparable at a glance.

export interface Series {
  values: number[]; // oldest -> newest, fixed length
  color: string;
  fill?: string;
  width?: number;
}

export class Chart {
  private ctx: CanvasRenderingContext2D;
  private w = 0;
  private h = 0;
  constructor(private canvas: HTMLCanvasElement) {
    this.ctx = canvas.getContext("2d")!;
    new ResizeObserver(() => this.resize()).observe(canvas);
    this.resize();
  }
  private resize() {
    const dpr = window.devicePixelRatio || 1;
    const r = this.canvas.getBoundingClientRect();
    this.w = Math.max(1, r.width);
    this.h = Math.max(1, r.height);
    this.canvas.width = Math.round(this.w * dpr);
    this.canvas.height = Math.round(this.h * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  draw(series: Series[], yMax: number, fmt: (v: number) => string, threshold?: { value: number; label: string }) {
    const { ctx, w, h } = this;
    const padL = 4, padR = 44, padT = 8, padB = 6;
    const cw = w - padL - padR, ch = h - padT - padB;
    ctx.clearRect(0, 0, w, h);
    const y = (v: number) => padT + ch - (Math.min(v, yMax) / yMax) * ch;

    // grid
    ctx.font = "10px ui-sans-serif, system-ui, sans-serif";
    ctx.textBaseline = "middle";
    for (const f of [0, 0.5, 1]) {
      const yy = Math.round(y(yMax * f)) + 0.5;
      ctx.strokeStyle = f === 0 ? "rgba(139,147,167,0.35)" : "rgba(139,147,167,0.12)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(padL, yy);
      ctx.lineTo(padL + cw, yy);
      ctx.stroke();
      if (f > 0) {
        ctx.fillStyle = "rgba(139,147,167,0.75)";
        ctx.fillText(fmt(yMax * f), padL + cw + 6, yy);
      }
    }
    if (threshold && threshold.value < yMax) {
      const yy = Math.round(y(threshold.value)) + 0.5;
      ctx.setLineDash([3, 4]);
      ctx.strokeStyle = "rgba(205,133,63,0.55)";
      ctx.beginPath();
      ctx.moveTo(padL, yy);
      ctx.lineTo(padL + cw, yy);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = "rgba(205,133,63,0.8)";
      ctx.textBaseline = "bottom";
      ctx.fillText(threshold.label, padL + 4, yy - 2);
      ctx.textBaseline = "middle";
    }

    for (const s of series) {
      const n = s.values.length;
      if (n < 2) continue;
      const x = (i: number) => padL + (i / (n - 1)) * cw;
      ctx.beginPath();
      s.values.forEach((v, i) => (i ? ctx.lineTo(x(i), y(v)) : ctx.moveTo(x(i), y(v))));
      if (s.fill) {
        ctx.save();
        ctx.lineTo(x(n - 1), y(0));
        ctx.lineTo(x(0), y(0));
        ctx.closePath();
        const g = ctx.createLinearGradient(0, padT, 0, padT + ch);
        g.addColorStop(0, s.fill);
        g.addColorStop(1, "rgba(0,0,0,0)");
        ctx.fillStyle = g;
        ctx.fill();
        ctx.restore();
        ctx.beginPath();
        s.values.forEach((v, i) => (i ? ctx.lineTo(x(i), y(v)) : ctx.moveTo(x(i), y(v))));
      }
      ctx.strokeStyle = s.color;
      ctx.lineWidth = s.width ?? 1.6;
      ctx.lineJoin = "round";
      ctx.stroke();
      // head dot
      const last = s.values[n - 1];
      ctx.fillStyle = s.color;
      ctx.beginPath();
      ctx.arc(x(n - 1), y(last), 2.2, 0, Math.PI * 2);
      ctx.fill();
    }
  }
}

/** Round a max up to a "nice" axis value. */
export function niceMax(v: number, floor: number): number {
  const m = Math.max(v, floor);
  const p = Math.pow(10, Math.floor(Math.log10(m)));
  for (const k of [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10]) if (k * p >= m) return k * p;
  return 10 * p;
}
