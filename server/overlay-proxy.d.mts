import type { IncomingMessage, ServerResponse } from 'node:http';
export interface OverlayBBox { west: number; south: number; east: number; north: number }
export const OVERLAY_SOURCES: Record<string, any>;
export function overlaySourcesPublic(): Array<Record<string, any>>;
export function parseBBox(raw: unknown): OverlayBBox | null;
export function imageSizeFor(bbox: OverlayBBox, maxDim?: number): { width: number; height: number };
export function buildUpstreamUrl(source: any, bbox: OverlayBBox, width: number, height: number): string;
export function handleOverlayApi(req: IncomingMessage, res: ServerResponse, urlObj: URL, root: string): Promise<boolean>;

export const HD_IMAGERY_SOURCES: Record<string, any>;
export const HD_IMAGERY_MAX_DISTANCE_KM: number;
export function hdImageryPublic(): { sources: string[]; maxDistanceKm: number; tileSources: Record<string, { maxZoom: number; tileSize: number }> };
export function buildHdImageryUrl(sourceId: string, bbox: OverlayBBox, width: number, height: number): string | null;

export const HD_TILE_SOURCES: Record<string, { maxZoom: number; ext: string; url: (z: number, x: number, y: number) => string }>;
export function buildHdTileUrl(sourceId: string, z: number, x: number, y: number): string | null;
