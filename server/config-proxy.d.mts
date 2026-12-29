import type { IncomingMessage, ServerResponse } from 'node:http';
export const KEY_DEFS: Array<{ id: string; label: string; description: string; url: string }>;
export function isAllowedKey(id: unknown): boolean;
export function validateKeyValue(value: unknown): string;
export function readEnvFileKeys(file: string): Set<string>;
export function updateEnvFile(file: string, key: string, value: string): void;
export function handleConfigApi(req: IncomingMessage, res: ServerResponse, urlObj: URL, root: string): Promise<boolean>;
