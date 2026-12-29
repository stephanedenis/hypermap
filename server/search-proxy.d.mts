import type { IncomingMessage, ServerResponse } from 'node:http';
export function normalizeSearchText(input: unknown): string;
export function expandSearchTerms(input: unknown): { raw: string; tokens: string[]; expanded: string };
export function scoreName(nameNorm: string, query: { raw: string; tokens: string[]; expanded: string }): number;
export function searchLocal(root: string, q: string, lat?: number, lon?: number, limit?: number): any[];
export function handleSearchApi(req: IncomingMessage, res: ServerResponse, urlObj: URL, root: string): Promise<boolean>;
