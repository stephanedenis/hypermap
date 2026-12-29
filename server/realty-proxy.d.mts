import type { IncomingMessage, ServerResponse } from 'node:http';
export function realtyKey(): string;
export function buildRealtySearchRequest(input: Record<string, unknown>, providerId?: string): { provider: any; providerId: string; url: string; query: Record<string, string>; radiusKm: number; resultCount: number; searchType: string };
export function buildRealtyDetailsRequest(providerId: string, id: unknown): { provider: any; providerId: string; url: string; id: string };
export function normalizeRealtyListing(item: unknown, providerId?: string): any;
export function normalizeRealtySearch(root: unknown, providerId?: string): { listings: any[]; withoutCoords: number; total: number; nextPage: boolean };
export function handleRealtyApi(req: IncomingMessage, res: ServerResponse, urlObj: URL, root: string): Promise<boolean>;
