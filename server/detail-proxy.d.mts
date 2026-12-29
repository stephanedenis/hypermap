import type { IncomingMessage, ServerResponse } from 'node:http';
export function handleDetailApi(req: IncomingMessage, res: ServerResponse, urlObj: URL, root: string): Promise<boolean>;
