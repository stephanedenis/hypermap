export const HMPK_MAGIC: string;
export const HMPK_VERSION: number;
export interface HmpkSectionInput { name: string; type: 'f32' | 'u32' | 'i32' | 'u16' | 'i16' | 'u8'; data: ArrayBufferView | ArrayLike<number>; itemSize?: number }
export function writeHmpk(file: string, meta: Record<string, any>, sections: HmpkSectionInput[]): { file: string; bytes: number; binLength: number };
export function readHmpk(buffer: Uint8Array | ArrayBuffer): { meta: any; sections: Record<string, any>; binLength: number };
