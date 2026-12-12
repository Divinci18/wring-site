// A small FIT decoder (Garmin's Flexible and Interoperable Data Transfer
// format), for the files on a Garmin watch: GARMIN/Monitor, Sleep, Metrics and
// HRVStatus. Generic: it returns every message as { num, fields } with raw
// field numbers and values (invalid values dropped, no scaling). The meaning of
// the numbers lives in garminfit.js. Field numbers follow Garmin's FIT SDK
// profile (github.com/garmin/fit-javascript-sdk, src/profile.js).
//
// Handles normal and compressed-timestamp record headers, little- and big-
// endian definitions, array fields, developer fields (skipped) and several FIT
// files chained in one. The file is untrusted: every read is bounds-checked
// and a damaged file ends decoding with an error rather than a hang.

export const FIT_EPOCH = 631065600; // 1989-12-31T00:00:00Z, in Unix seconds

// base type id (low 5 bits) → [size, invalid value check]
const BASE = {
  0x00: 1, // enum
  0x01: 1, // sint8
  0x02: 1, // uint8
  0x03: 2, // sint16
  0x04: 2, // uint16
  0x05: 4, // sint32
  0x06: 4, // uint32
  0x07: 1, // string
  0x08: 4, // float32
  0x09: 8, // float64
  0x0a: 1, // uint8z
  0x0b: 2, // uint16z
  0x0c: 4, // uint32z
  0x0d: 1, // byte
  0x0e: 8, // sint64
  0x0f: 8, // uint64
  0x10: 8, // uint64z
};

function readValue(dv, p, id, le) {
  switch (id) {
    case 0x00: { const v = dv.getUint8(p); return v === 0xff ? null : v; }
    case 0x01: { const v = dv.getInt8(p); return v === 0x7f ? null : v; }
    case 0x02: { const v = dv.getUint8(p); return v === 0xff ? null : v; }
    case 0x03: { const v = dv.getInt16(p, le); return v === 0x7fff ? null : v; }
    case 0x04: { const v = dv.getUint16(p, le); return v === 0xffff ? null : v; }
    case 0x05: { const v = dv.getInt32(p, le); return v === 0x7fffffff ? null : v; }
    case 0x06: { const v = dv.getUint32(p, le); return v === 0xffffffff ? null : v; }
    case 0x08: { const v = dv.getFloat32(p, le); return dv.getUint32(p, le) === 0xffffffff || !Number.isFinite(v) ? null : v; }
    case 0x09: { const v = dv.getFloat64(p, le); return Number.isFinite(v) && !(dv.getUint32(p, le) === 0xffffffff && dv.getUint32(p + 4, le) === 0xffffffff) ? v : null; }
    case 0x0a: { const v = dv.getUint8(p); return v === 0 ? null : v; }
    case 0x0b: { const v = dv.getUint16(p, le); return v === 0 ? null : v; }
    case 0x0c: { const v = dv.getUint32(p, le); return v === 0 ? null : v; }
    case 0x0d: { const v = dv.getUint8(p); return v === 0xff ? null : v; }
    case 0x0e: { const v = dv.getBigInt64(p, le); return v === 0x7fffffffffffffffn ? null : Number(v); }
    case 0x0f: { const v = dv.getBigUint64(p, le); return v === 0xffffffffffffffffn ? null : Number(v); }
    case 0x10: { const v = dv.getBigUint64(p, le); return v === 0n ? null : Number(v); }
    default: return null;
  }
}

const text = new TextDecoder();

function readField(bytes, dv, p, size, baseType, le) {
  const id = baseType & 0x1f;
  if (id === 0x07) {
    const s = bytes.subarray(p, p + size);
    const end = s.indexOf(0);
    const str = text.decode(end < 0 ? s : s.subarray(0, end));
    return str || null;
  }
  const n = BASE[id];
  if (!n || size % n) return null; // unknown type or odd size: skip the field
  if (size === n) return readValue(dv, p, id, le);
  const out = [];
  for (let q = 0; q < size; q += n) out.push(readValue(dv, p + q, id, le));
  return out.every((v) => v == null) ? null : out;
}

export function isFit(bytes) {
  return bytes && bytes.length >= 12 && (bytes[0] === 12 || bytes[0] === 14) && bytes[8] === 0x2e && bytes[9] === 0x46 && bytes[10] === 0x49 && bytes[11] === 0x54; // ".FIT"
}

/**
 * Decodes every FIT file chained in `bytes`.
 * Returns { messages: [{ num, fields: { [fieldNum]: value } }], warnings: string[] }.
 * fields[253] (timestamp) is filled in for compressed-timestamp records, as
 * Unix seconds in `time`; raw FIT seconds stay in fields[253].
 */
export function decodeFit(bytes, { maxMessages = 2_000_000 } = {}) {
  if (!(bytes instanceof Uint8Array)) bytes = new Uint8Array(bytes);
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const messages = [];
  const warnings = [];
  let start = 0;
  while (start + 12 <= bytes.length) {
    const head = bytes.subarray(start);
    if (!isFit(head)) {
      if (!messages.length) throw new Error('This is not a FIT file.');
      break;
    }
    const headerSize = head[0];
    const dataSize = dv.getUint32(start + 4, true);
    let p = start + headerSize;
    let end = p + dataSize;
    if (end > bytes.length) { warnings.push('The file ends early; read what was there.'); end = bytes.length; }
    const defs = new Map();
    let lastTime = null;
    try {
      while (p < end) {
        const h = bytes[p++];
        if (h & 0x80) {
          // compressed timestamp header: local type in bits 5–6, 5-bit time offset
          const local = (h >> 5) & 0x03;
          const offset = h & 0x1f;
          const def = defs.get(local);
          if (!def) throw new Error('data before its definition');
          if (lastTime != null) {
            lastTime = offset >= (lastTime & 0x1f) ? lastTime - (lastTime & 0x1f) + offset : lastTime - (lastTime & 0x1f) + offset + 0x20;
          }
          p = readData(def, p, lastTime);
          continue;
        }
        const local = h & 0x0f;
        if (h & 0x40) {
          const dev = (h & 0x20) !== 0;
          if (p + 5 > end) throw new Error('definition past end');
          const le = bytes[p + 1] === 0;
          const num = dv.getUint16(p + 2, le);
          const count = bytes[p + 4];
          p += 5;
          const fields = [];
          for (let i = 0; i < count; i++, p += 3) {
            if (p + 3 > end) throw new Error('definition past end');
            fields.push([bytes[p], bytes[p + 1], bytes[p + 2]]);
          }
          let devSize = 0;
          if (dev) {
            const n = bytes[p++];
            for (let i = 0; i < n; i++, p += 3) devSize += bytes[p + 1];
          }
          const size = fields.reduce((a, f) => a + f[1], 0) + devSize;
          defs.set(local, { num, le, fields, devSize, size });
        } else {
          const def = defs.get(local);
          if (!def) throw new Error('data before its definition');
          p = readData(def, p, null);
        }
      }
    } catch (e) {
      warnings.push(`Stopped reading part of the file (${e.message}).`);
    }
    start = start + headerSize + dataSize + 2; // + CRC

    function readData(def, q, compressedTime) {
      if (q + def.size > end) throw new Error('record past end');
      const fields = {};
      for (const [n, size, base] of def.fields) {
        const v = readField(bytes, dv, q, size, base, def.le);
        if (v != null) fields[n] = v;
        q += size;
      }
      q += def.devSize;
      if (typeof fields[253] === 'number') lastTime = fields[253];
      else if (compressedTime != null) fields[253] = compressedTime;
      if (messages.length >= maxMessages) throw new Error('too many records');
      messages.push({ num: def.num, fields, time: typeof fields[253] === 'number' ? fields[253] + FIT_EPOCH : null });
      return q;
    }
  }
  return { messages, warnings };
}
