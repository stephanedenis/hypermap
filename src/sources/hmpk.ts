// Lecture navigateur du format HMPK : vues typées sans copie dans le fichier chargé.
import type { RawHmpk } from '../types';

const TYPE_INFO: Record<string, { bytes: number; Ctor: any }> = {
  f32: { bytes: 4, Ctor: Float32Array },
  u32: { bytes: 4, Ctor: Uint32Array },
  i32: { bytes: 4, Ctor: Int32Array },
  u16: { bytes: 2, Ctor: Uint16Array },
  i16: { bytes: 2, Ctor: Int16Array },
  u8: { bytes: 1, Ctor: Uint8Array },
};

export function parseHmpk(buffer: ArrayBuffer): RawHmpk {
  const view = new DataView(buffer);
  const magic = new TextDecoder().decode(new Uint8Array(buffer, 0, 4));
  if (magic !== 'HMPK') throw new Error('Fichier HMPK invalide');
  const version = view.getUint32(4, true);
  if (version !== 1) throw new Error(`Version HMPK non supportée : ${version}`);
  const jsonLength = view.getUint32(8, true);
  const meta = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 16, jsonLength)));
  const binStart = 16 + jsonLength + ((4 - ((16 + jsonLength) % 4)) % 4);
  return { meta, buffer, binStart };
}

export function hmpkSection<T extends ArrayBufferView = Float32Array>(raw: RawHmpk, name: string): T {
  const info = raw.meta.sections?.[name];
  if (!info) throw new Error(`Section HMPK absente : ${name}`);
  const type = TYPE_INFO[info.type];
  if (!type) throw new Error(`Type HMPK inconnu : ${info.type}`);
  const start = raw.binStart + info.offset;
  if (start % type.bytes !== 0) throw new Error(`Section HMPK non alignée : ${name}`);
  return new type.Ctor(raw.buffer, start, info.length / type.bytes) as T;
}
