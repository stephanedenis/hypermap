import type { OverlayDef, OverlayFrame } from '../plugin-api';
import { overlayIdToLayerId } from '../core/layers';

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

  draw(frame: Omit<OverlayFrame, 'ctx'>, order: string[] = [], opacities: Record<string, number> = {}): void {
    const ctx = this.ctx;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this.overlayCanvas.width, this.overlayCanvas.height);
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    const rank = (e: Entry): number => {
      const lid = overlayIdToLayerId(e.overlay.id);
      const idx = lid ? order.indexOf(lid) : -1;
      // Calques réordonnables : rang explicite dans layerOrder ; overlays tiers inconnus : au-dessus, par zIndex.
      return idx >= 0 ? idx : 1000 + (e.overlay.zIndex ?? 50);
    };
    const sorted = [...this.entries].sort((a, b) => rank(a) - rank(b) || a.seq - b.seq);
    const fullFrame: OverlayFrame = { ...frame, ctx };
    for (const e of sorted) {
      ctx.save();
      const lid = overlayIdToLayerId(e.overlay.id);
      const op = lid ? Number(opacities[lid]) : 1;
      ctx.globalAlpha = Number.isFinite(op) ? Math.max(0, Math.min(1, op)) : 1;
      try { e.overlay.draw(ctx, fullFrame); } catch (err) { console.error(`[overlay:${e.overlay.id}]`, err); }
      ctx.restore();
    }
  }
}
