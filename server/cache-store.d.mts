export function cacheRoot(root: string): string;
export function cacheDir(root: string, ...parts: string[]): string;
export function cacheStats(root: string): {
  root: string; relativeRoot: string; exists: boolean; totalBytes: number; totalFiles: number;
  categories: Record<string, { files: number; bytes: number; label: string }>;
  offlineReady: boolean; note: string;
};
