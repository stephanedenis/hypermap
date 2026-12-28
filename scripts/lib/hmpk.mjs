// Format binaire HMPK : en-tête + JSON + sections typées alignées sur 4 octets.
// Utilisé par les packs vectoriels et le pack des bassins versants.
import fs from 'node:fs';
import path from 'node:path';

export const HMPK_MAGIC = 'HMPK';
export const HMPK_VERSION = 1;

const TYPE_INFO = {
  f32: { bytes: 4, Array: Float32Array },
  u32: { bytes: 4, Array: Uint32Array },
  i32: { bytes: 4, Array: Int32Array },
  u16: { bytes: 2, Array: Uint16Array },
  i16: { bytes: 2, Array: Int16Array },
  u8: { bytes: 1, Array: Uint8Array },
};

/**
 * @param {string} file
 * @param {Record<string, any>} meta
 * @param {Array<{name: string, type: keyof typeof TYPE_INFO, data: ArrayBufferView | ArrayLike<number>, itemSize?: number}>} sections
 */
export function writeHmpk(file, meta, sections) {
  const chunks = [];
  const manifest = { ...meta, sections: {} };
  let offset = 0;
  for (const section of sections) {
    const info = TYPE_INFO[section.type];
    if (!info) throw new Error(`Type HMPK inconnu: ${section.type}`);
    const data = section.data instanceof info.Array
      ? section.data
      : new info.Array(section.data);
    const bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    const pad = (4 - (offset % 4)) % 4;
    if (pad) {
      chunks.push(new Uint8Array(pad));
      offset += pad;
    }
    manifest.sections[section.name] = {
      offset,
      length: bytes.byteLength,
      count: data.length,
      type: section.type,
      itemSize: section.itemSize ?? 1,
    };
    chunks.push(bytes);
    offset += bytes.byteLength;
  }
  const json = new TextEncoder().encode(JSON.stringify(manifest));
  const padding = (4 - ((16 + json.byteLength) % 4)) % 4;
  const binLength = offset;
  const total = 16 + json.byteLength + padding + binLength;
  const out = new Uint8Array(total);
  const view = new DataView(out.buffer);
  out.set(new TextEncoder().encode(HMPK_MAGIC), 0);
  view.setUint32(4, HMPK_VERSION, true);
  view.setUint32(8, json.byteLength, true);
  view.setUint32(12, binLength, true);
  out.set(json, 16);
  const binStart = 16 + json.byteLength + padding;
  let cursor = binStart;
  for (const chunk of chunks) {
    out.set(chunk, cursor);
    cursor += chunk.byteLength;
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, out);
  return { file, bytes: total, binLength };
}

/** Vue navigateur/Node d'un HMPK déjà chargé en mémoire. */
export function readHmpk(buffer) {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const magic = new TextDecoder().decode(bytes.subarray(0, 4));
  if (magic !== HMPK_MAGIC) throw new Error('Fichier HMPK invalide');
  const version = view.getUint32(4, true);
  if (version !== HMPK_VERSION) throw new Error(`Version HMPK non supportée: ${version}`);
  const jsonLength = view.getUint32(8, true);
  const binLength = view.getUint32(12, true);
  const meta = JSON.parse(new TextDecoder().decode(bytes.subarray(16, 16 + jsonLength)));
  const binStart = 16 + jsonLength + ((4 - ((16 + jsonLength) % 4)) % 4);
  const sections = {};
  for (const [name, info] of Object.entries(meta.sections)) {
    const start = binStart + info.offset;
    const infoType = TYPE_INFO[info.type];
    // Copie alignée pour éviter les vues non alignées sur un buffer arbitraire.
    // Uint8Array.prototype.slice copie réellement (Buffer#slice ne renvoie qu'une vue).
    const copy = Uint8Array.prototype.slice.call(bytes, start, start + info.length).buffer;
    sections[name] = new infoType.Array(copy);
  }
  return { meta, sections, binLength };
}
