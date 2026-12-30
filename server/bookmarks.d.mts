export function emptyBookmarks(): any;
export function loadBookmarks(root: string): any;
export function saveBookmarks(root: string, store: any): void;
export function parseGoogleMapsUrl(url: string): { lat: number; lon: number } | null;
export function parseImport(text: string, filename?: string): { format: string; places: any[]; skipped: number };
export function exportKml(store: any): string;
export function exportGeoJson(store: any): string;
export function exportCsv(store: any): string;
export function handleBookmarksApi(req: any, res: any, urlObj: URL, root: string): Promise<boolean>;
