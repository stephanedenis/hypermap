import type { IncomingMessage, ServerResponse } from 'node:http';
export interface OverlayBBox { west: number; south: number; east: number; north: number }
export const OVERLAY_SOURCES: Record<string, any>;
export function overlaySourcesPublic(): Array<Record<string, any>>;
export function parseBBox(raw: unknown): OverlayBBox | null;
export function imageSizeFor(bbox: OverlayBBox, maxDim?: number): { width: number; height: number };
export function buildUpstreamUrl(source: any, bbox: OverlayBBox, width: number, height: number): string;
export function handleOverlayApi(req: IncomingMessage, res: ServerResponse, urlObj: URL, root: string): Promise<boolean>;
