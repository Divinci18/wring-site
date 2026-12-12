// Minimal ZIP reader for the browser (and Node ≥ 22, which the tests use).
// It reads only the central directory at the end of the file, then streams one
// entry at a time through DecompressionStream. A 1 GB Apple Health export
// never has to fit in memory. Supports stored and deflated entries and ZIP64;
// password-protected entries are refused with a clear message.

const u16 = (v, o) => v.getUint16(o, true);
const u32 = (v, o) => v.getUint32(o, true);
const u64 = (v, o) => Number(v.getBigUint64(o, true));

async function view(blob, start, end) {
  return new DataView(await blob.slice(start, end).arrayBuffer());
}

export async function isZip(blob) {
  if (!blob || blob.size < 22) return false;
  const v = await view(blob, 0, 4);
  return u32(v, 0) === 0x04034b50;
}

export async function listEntries(blob) {
  const tailLen = Math.min(blob.size, 22 + 0xffff + 20);
  const tail = await view(blob, blob.size - tailLen, blob.size);
  let eocd = -1;
  for (let i = tail.byteLength - 22; i >= 0; i--) if (u32(tail, i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error('This file is not a readable zip (no central directory).');
  let count = u16(tail, eocd + 10);
  let cdSize = u32(tail, eocd + 12);
  let cdOffset = u32(tail, eocd + 16);
  if (cdOffset === 0xffffffff || cdSize === 0xffffffff || count === 0xffff) {
    const loc = eocd - 20;
    if (loc < 0 || u32(tail, loc) !== 0x07064b50) throw new Error('Corrupt ZIP64 archive.');
    const at = u64(tail, loc + 8);
    const z = await view(blob, at, at + 56);
    if (u32(z, 0) !== 0x06064b50) throw new Error('Corrupt ZIP64 archive.');
    count = u64(z, 32);
    cdSize = u64(z, 40);
    cdOffset = u64(z, 48);
  }
  const cd = await view(blob, cdOffset, cdOffset + cdSize);
  const dec = new TextDecoder();
  const entries = [];
  let p = 0;
  for (let i = 0; i < count; i++) {
    if (p + 46 > cd.byteLength || u32(cd, p) !== 0x02014b50) throw new Error('Corrupt zip central directory.');
    const flags = u16(cd, p + 8);
    const method = u16(cd, p + 10);
    let compSize = u32(cd, p + 20);
    let size = u32(cd, p + 24);
    const nameLen = u16(cd, p + 28), extraLen = u16(cd, p + 30), commentLen = u16(cd, p + 32);
    let offset = u32(cd, p + 42);
    const name = dec.decode(new Uint8Array(cd.buffer, cd.byteOffset + p + 46, nameLen));
    let e = p + 46 + nameLen;
    const eEnd = e + extraLen;
    while (e + 4 <= eEnd) {
      const id = u16(cd, e), len = u16(cd, e + 2);
      if (id === 0x0001) {
        let q = e + 4;
        if (size === 0xffffffff) { size = u64(cd, q); q += 8; }
        if (compSize === 0xffffffff) { compSize = u64(cd, q); q += 8; }
        if (offset === 0xffffffff) { offset = u64(cd, q); q += 8; }
      }
      e += 4 + len;
    }
    entries.push({ name, method, compSize, size, offset, encrypted: (flags & 1) === 1, dir: name.endsWith('/') });
    p = eEnd + commentLen;
  }
  return entries;
}

// A ReadableStream of the entry's uncompressed bytes. onProgress(read, total)
// reports compressed bytes consumed.
export async function entryStream(blob, entry, { onProgress } = {}) {
  if (entry.encrypted) throw new Error(`${entry.name} is password-protected. Unzip it with the password first (for example in the Files app), then choose the files inside.`);
  const h = await view(blob, entry.offset, entry.offset + 30);
  if (u32(h, 0) !== 0x04034b50) throw new Error('Corrupt zip entry header.');
  const start = entry.offset + 30 + u16(h, 26) + u16(h, 28);
  let raw = blob.slice(start, start + entry.compSize).stream();
  if (onProgress) {
    let n = 0;
    raw = raw.pipeThrough(new TransformStream({ transform(chunk, ctl) { n += chunk.byteLength; onProgress(n, entry.compSize); ctl.enqueue(chunk); } }));
  }
  if (entry.method === 0) return raw;
  if (entry.method === 8) return raw.pipeThrough(new DecompressionStream('deflate-raw'));
  throw new Error(`${entry.name}: unsupported zip compression (method ${entry.method}).`);
}

export async function entryText(blob, entry) {
  return new Response(await entryStream(blob, entry)).text();
}
