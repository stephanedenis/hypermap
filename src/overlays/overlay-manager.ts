import type { OverlayDef, OverlayFrame } from '../plugin-api';

interface Entry { overlay: OverlayDef; owner: string; seq: number }

/** Gère le canvas 2D superposé et l'ordre de dessin des overlays (intégrés et plugins). */
export class OverlayManager {
  private entries: Entry[] = [];
  private seq = 0;
  private overlayCanvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private dpr = 1;
  private cssWidth = 1;
  private cssHeight = 1;

  constructor(canvas: HTMLCanvasElement) {
    this.overlayCanvas = canvas;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D indisponible');
    this.ctx = ctx;
  }

  resize(cssWidth: number, cssHeight: number, dpr: number): void {
    this.cssWidth = Math.max(1, cssWidth);
    this.cssHeight = Math.max(1, cssHeight);
    this.dpr = dpr;
    const w = Math.round(this.cssWidth * dpr), h = Math.round(this.cssHeight * dpr);
    if (this.overlayCanvas.width !== w || this.overlayCanvas.height !== h) {
      this.overlayCanvas.width = w;
      this.overlayCanvas.height = h;
    }
  }

  register(overlay: OverlayDef, owner: string): () => void {
    if (this.entries.some((e) => e.overlay.id === overlay.id)) throw new Error(`Overlay déjà enregistré : ${overlay.id}`);
    const entry: Entry = { overlay, owner, seq: this.seq++ };
    this.entries.push(entry);
    return () => { this.entries = this.entries.filter((e) => e !== entry); };
  }

  unregisterOwner(owner: string): void {
    this.entries = this.entries.filter((e) => e.owner !== owner);
  }

  ids(): string[] { return this.entries.map((e) => e.overlay.id); }

  draw(frame: Omit<OverlayFrame, 'ctx'>): void {
    const ctx = this.ctx;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this.overlayCanvas.width, this.overlayCanvas.height);
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    const sorted = [...this.entries].sort((a, b) => (a.overlay.zIndex ?? 50) - (b.overlay.zIndex ?? 50) || a.seq - b.seq);
    const fullFrame: OverlayFrame = { ...frame, ctx };
    for (const e of sorted) {
      ctx.save();
      try { e.overlay.draw(ctx, fullFrame); } catch (err) { console.error(`[overlay:${e.overlay.id}]`, err); }
      ctx.restore();
    }
  }
}
