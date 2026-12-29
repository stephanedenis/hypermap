import type { IncomingMessage, ServerResponse } from 'node:http';
export function handleGevApi(req: IncomingMessage, res: ServerResponse, urlObj: URL, root: string): Promise<boolean>;
