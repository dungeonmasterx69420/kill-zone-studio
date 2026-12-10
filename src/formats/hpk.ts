// custom.hpk: the game's store of other players' spray logos, each a small WAD file kept under the
// MD5 of its bytes (the name the server announces a player's logo by).
//
// File: "HPAK", version 1, offset of the directory; the directory is a count and one 144-byte entry
// per file: the game's resource record (name[64], type, index, size, flags, MD5[16], ...; 136 bytes),
// then the file's offset and length.

const ENTRY = 144;

export interface HpkFile {
  /** The stored file of that MD5 (32 hex digits, lower case), null when it is not there. */
  get(md5: string): Uint8Array | null;
  readonly count: number;
}

export function parseHpk(bytes: Uint8Array): HpkFile {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length < 12 || String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]) !== 'HPAK') throw new Error('not an HPAK file');
  const version = dv.getInt32(4, true);
  if (version !== 1) throw new Error(`HPAK version ${version}`);
  const dir = dv.getInt32(8, true);
  if (dir < 12 || dir + 4 > bytes.length) throw new Error('bad directory offset');
  const count = dv.getInt32(dir, true);
  if (count < 0 || dir + 4 + count * ENTRY > bytes.length) throw new Error('bad directory');
  const index = new Map<string, [number, number]>();
  for (let i = 0; i < count; i++) {
    const o = dir + 4 + i * ENTRY;
    let md5 = '';
    for (let k = 0; k < 16; k++) md5 += bytes[o + 77 + k].toString(16).padStart(2, '0');
    const offset = dv.getInt32(o + 136, true), length = dv.getInt32(o + 140, true);
    if (offset >= 12 && length > 0 && offset + length <= bytes.length) index.set(md5, [offset, length]);
  }
  return {
    count: index.size,
    get(md5: string): Uint8Array | null {
      const e = index.get(md5.toLowerCase());
      return e ? bytes.subarray(e[0], e[0] + e[1]) : null;
    },
  };
}
