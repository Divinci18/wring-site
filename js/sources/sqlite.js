// A small read-only SQLite reader, for the browser and Node. It walks table
// b-trees straight from the file's bytes: no WebAssembly, no dependencies.
// Enough for Health Connect's export (a zip holding one SQLite database).
//
// Supported: page sizes 512–65536, reserved bytes, overflow pages, UTF-8 and
// UTF-16 text, INTEGER PRIMARY KEY (rowid) columns, columns added later with
// ALTER TABLE. Not supported: reading uncheckpointed WAL files (the export is
// a finished copy), indexes, WITHOUT ROWID tables (skipped).
//
// The file is untrusted: every page number and length is bounds-checked, each
// page is visited at most once per table walk, and tree depth is capped.

const MAGIC = 'SQLite format 3\0';

export function isSQLite(bytes) {
  if (!bytes || bytes.length < 100) return false;
  for (let i = 0; i < 16; i++) if (bytes[i] !== MAGIC.charCodeAt(i)) return false;
  return true;
}

class Corrupt extends Error {
  constructor(what) { super(`This database file is damaged or not supported (${what}).`); }
}

// SQLite's variable-length integer: 1–9 bytes, big-endian, 7 bits per byte
// (8 in the ninth). Returns [value, bytesRead].
function varint(b, p) {
  let v = 0;
  for (let i = 0; i < 8; i++) {
    if (p + i >= b.length) throw new Corrupt('varint past end');
    const x = b[p + i];
    v = v * 128 + (x & 0x7f);
    if (!(x & 0x80)) return [v, i + 1];
  }
  if (p + 8 >= b.length) throw new Corrupt('varint past end');
  return [v * 256 + b[p + 8], 9];
}

// Column names from a CREATE TABLE statement, and which one (if any) is the
// INTEGER PRIMARY KEY alias of the rowid.
export function parseColumns(sql) {
  const open = sql.indexOf('(');
  const close = sql.lastIndexOf(')');
  if (open < 0 || close < open) return { columns: [], rowidColumn: -1, withoutRowid: false };
  const withoutRowid = /\)\s*WITHOUT\s+ROWID\s*;?\s*$/i.test(sql);
  const body = sql.slice(open + 1, close);
  const parts = [];
  let depth = 0, quote = null, cur = '';
  for (const ch of body) {
    if (quote) { cur += ch; if (ch === quote) quote = null; continue; }
    if (ch === '"' || ch === "'" || ch === '`') { quote = ch; cur += ch; continue; }
    if (ch === '[') { quote = ']'; cur += ch; continue; }
    if (ch === '(') depth++;
    if (ch === ')') depth--;
    if (ch === ',' && depth === 0) { parts.push(cur.trim()); cur = ''; continue; }
    cur += ch;
  }
  if (cur.trim()) parts.push(cur.trim());
  const columns = [];
  let rowidColumn = -1;
  for (const part of parts) {
    if (/^(CONSTRAINT|PRIMARY\s+KEY|UNIQUE|CHECK|FOREIGN\s+KEY)\b/i.test(part)) continue;
    const m = /^(?:"((?:[^"]|"")*)"|`([^`]*)`|\[([^\]]*)\]|'([^']*)'|(\S+))\s*(.*)$/s.exec(part);
    if (!m) continue;
    const name = m[1] != null ? m[1].replace(/""/g, '"') : m[2] ?? m[3] ?? m[4] ?? m[5];
    const rest = m[6] || '';
    if (/^INTEGER\b/i.test(rest) && /\bPRIMARY\s+KEY\b/i.test(rest) && !/\bPRIMARY\s+KEY\s+DESC\b/i.test(rest)) rowidColumn = columns.length;
    columns.push(name);
  }
  return { columns, rowidColumn, withoutRowid };
}

export class SQLiteReader {
  constructor(bytes) {
    if (!(bytes instanceof Uint8Array)) bytes = new Uint8Array(bytes);
    if (!isSQLite(bytes)) throw new Error('This is not a SQLite database file.');
    this.b = bytes;
    this.dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let ps = this.dv.getUint16(16);
    if (ps === 1) ps = 65536;
    if (ps < 512 || ps > 65536 || (ps & (ps - 1))) throw new Corrupt('page size');
    this.pageSize = ps;
    this.usable = ps - bytes[20];
    if (this.usable < 480) throw new Corrupt('reserved space');
    this.pageCount = Math.floor(bytes.length / ps);
    const enc = this.dv.getUint32(56);
    this.text = new TextDecoder(enc === 2 ? 'utf-16le' : enc === 3 ? 'utf-16be' : 'utf-8');
    this._schema = null;
  }

  pageStart(n) {
    if (!Number.isInteger(n) || n < 1 || n > this.pageCount) throw new Corrupt(`page ${n} out of range`);
    return (n - 1) * this.pageSize;
  }

  // Payload of one cell, following overflow pages. Returns a Uint8Array.
  payload(p, size) {
    const U = this.usable;
    const X = U - 35;
    if (size <= X) {
      if (p + size > this.b.length) throw new Corrupt('cell past end');
      return this.b.subarray(p, p + size);
    }
    const M = Math.floor(((U - 12) * 32) / 255) - 23;
    const K = M + ((size - M) % (U - 4));
    const local = K <= X ? K : M;
    if (size > 1 << 30) throw new Corrupt('cell too large');
    const out = new Uint8Array(size);
    out.set(this.b.subarray(p, p + local), 0);
    let have = local;
    let next = this.dv.getUint32(p + local);
    const seen = new Set();
    while (have < size) {
      if (seen.has(next)) throw new Corrupt('overflow loop');
      seen.add(next);
      const s = this.pageStart(next);
      const n = Math.min(U - 4, size - have);
      out.set(this.b.subarray(s + 4, s + 4 + n), have);
      have += n;
      next = this.dv.getUint32(s);
    }
    return out;
  }

  // Decode a record into an array of values.
  record(buf) {
    const [hlen, h0] = varint(buf, 0);
    if (hlen > buf.length) throw new Corrupt('record header');
    const types = [];
    for (let p = h0; p < hlen;) { const [t, n] = varint(buf, p); types.push(t); p += n; }
    const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    const out = [];
    let p = hlen;
    for (const t of types) {
      let v = null, len = 0;
      switch (t) {
        case 0: break;
        case 1: v = dv.getInt8(p); len = 1; break;
        case 2: v = dv.getInt16(p); len = 2; break;
        case 3: v = (dv.getInt8(p) << 16) | dv.getUint16(p + 1); len = 3; break;
        case 4: v = dv.getInt32(p); len = 4; break;
        case 5: v = dv.getInt16(p) * 2 ** 32 + dv.getUint32(p + 2); len = 6; break;
        case 6: { const big = dv.getBigInt64(p); v = big >= BigInt(Number.MIN_SAFE_INTEGER) && big <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(big) : big; len = 8; break; }
        case 7: v = dv.getFloat64(p); len = 8; break;
        case 8: v = 0; break;
        case 9: v = 1; break;
        case 10: case 11: throw new Corrupt('reserved serial type');
        default:
          if (t % 2 === 0) { len = (t - 12) / 2; v = buf.slice(p, p + len); }
          else { len = (t - 13) / 2; v = this.text.decode(buf.subarray(p, p + len)); }
      }
      if (p + len > buf.length) throw new Corrupt('record past end');
      out.push(v);
      p += len;
    }
    return out;
  }

  // Yields [rowid, values[]] for every row of the table b-tree rooted at `root`.
  *walk(root) {
    const seen = new Set();
    const stack = [[root, 0]];
    while (stack.length) {
      const [page, depth] = stack.pop();
      if (depth > 40) throw new Corrupt('tree too deep');
      if (seen.has(page)) throw new Corrupt('page visited twice');
      seen.add(page);
      const base = this.pageStart(page);
      const h = base + (page === 1 ? 100 : 0);
      const type = this.b[h];
      const cells = this.dv.getUint16(h + 3);
      if (type === 0x0d) {
        for (let i = 0; i < cells; i++) {
          let p = base + this.dv.getUint16(h + 8 + i * 2);
          const [size, a] = varint(this.b, p); p += a;
          const [rowid, c] = varint(this.b, p); p += c;
          yield [rowid, this.record(this.payload(p, size))];
        }
      } else if (type === 0x05) {
        // push right-most child first so rows come out in rowid order
        stack.push([this.dv.getUint32(h + 8), depth + 1]);
        for (let i = cells - 1; i >= 0; i--) {
          const p = base + this.dv.getUint16(h + 12 + i * 2);
          stack.push([this.dv.getUint32(p), depth + 1]);
        }
      } else {
        throw new Corrupt(`unexpected page type ${type}`);
      }
    }
  }

  // [{ type, name, tbl_name, rootpage, sql }] from sqlite_master.
  schema() {
    if (!this._schema) {
      this._schema = [];
      for (const [, v] of this.walk(1)) this._schema.push({ type: v[0], name: v[1], tbl_name: v[2], rootpage: v[3], sql: v[4] ?? '' });
    }
    return this._schema;
  }

  // { name: { columns, rowidColumn, rootpage } } for every ordinary rowid table.
  tables() {
    const out = {};
    for (const e of this.schema()) {
      if (e.type !== 'table' || !e.rootpage || /^sqlite_/.test(e.name)) continue;
      const cols = parseColumns(e.sql);
      if (cols.withoutRowid) continue;
      out[e.name] = { ...cols, rootpage: e.rootpage };
    }
    return out;
  }

  hasTable(name) { return name in this.tables(); }

  // Yields one plain object per row. A column added by ALTER TABLE after a row
  // was written reads as null for that row.
  *rows(name) {
    const t = this.tables()[name];
    if (!t) return;
    for (const [rowid, vals] of this.walk(t.rootpage)) {
      const row = {};
      t.columns.forEach((c, i) => { row[c] = i === t.rowidColumn ? rowid : vals[i] ?? null; });
      yield row;
    }
  }
}
