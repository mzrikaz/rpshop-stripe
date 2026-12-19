// WordPress stores option arrays as PHP-serialized text (a:N:{s:..}). Reads strings, numbers, booleans and nested
// arrays (the old WooCommerce Stripe settings hold lists). Anything else returns null. Lengths in the text are bytes.
// Bounded: 50000 characters, 2000 values, depth 4. Never used on visitor input: only on the old plugin's option.
function utf8(str) {
  const out = [];
  for (const ch of String(str)) {
    const c = ch.codePointAt(0);
    if (c < 0x80) out.push(c);
    else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 63));
    else if (c < 0x10000) out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
    else out.push(0xf0 | (c >> 18), 0x80 | ((c >> 12) & 63), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
  }
  return out;
}

function decodeBytes(bytes) {
  const pct = bytes.map((x) => '%' + x.toString(16).padStart(2, '0')).join('');
  try { return decodeURIComponent(pct); } catch (e) { return bytes.map((x) => String.fromCharCode(x)).join(''); }
}

function unserialize(text) {
  if (typeof text !== 'string' || text.length > 50000) return null;
  const b = utf8(text);
  let p = 0;
  let budget = 2000;
  const readUntil = (ch) => {
    const s = p;
    while (p < b.length && b[p] !== ch) p++;
    if (p >= b.length) throw new Error('bad');
    const out = decodeBytes(b.slice(s, p));
    p++;
    return out;
  };
  const expect = (c) => {
    if (b[p] !== c) throw new Error('bad');
    p++;
  };
  const count = () => {
    const s = readUntil(58);
    if (!/^\d{1,6}$/.test(s)) throw new Error('bad');
    return Number(s);
  };
  const SCALAR = { b: /^[01]$/, i: /^-?\d{1,20}$/, d: /^-?(\d+(\.\d*)?|\.\d+)([eE][-+]?\d+)?$|^-?INF$|^NAN$/ };
  const val = (depth) => {
    if (--budget < 0 || p >= b.length || depth > 4) throw new Error('bad');
    const t = String.fromCharCode(b[p]);
    p++;
    if (t === 'N') { expect(59); return null; }
    expect(58);
    if (SCALAR[t]) {
      const v = readUntil(59);
      if (!SCALAR[t].test(v)) throw new Error('bad');
      return v;
    }
    if (t === 's') {
      const len = count();
      expect(34);
      if (p + len > b.length) throw new Error('bad');
      const v = decodeBytes(b.slice(p, p + len));
      p += len;
      expect(34);
      expect(59);
      return v;
    }
    if (t === 'a') {
      const n = count();
      if (n > 500) throw new Error('bad');
      expect(123);
      // No prototype: a "__proto__" key stays a plain key.
      const out = Object.create(null);
      for (let i = 0; i < n; i++) {
        const kt = String.fromCharCode(b[p]);
        if (kt !== 's' && kt !== 'i') throw new Error('bad');
        const k = String(val(depth + 1));
        const v = val(depth + 1);
        // Keys that would change an object's prototype when merged: dropped.
        if (k !== '__proto__' && k !== 'constructor' && k !== 'prototype') out[k] = v;
      }
      expect(125);
      return out;
    }
    throw new Error('bad');
  };
  try {
    const v = val(0);
    if (p !== b.length) return null;
    return v && typeof v === 'object' ? v : null;
  } catch (e) {
    return null;
  }
}

// An option value as an object: PHP-serialized text (WordPress), JSON text (the core may return a stored object so),
// an object the core already decoded, or null. JSON: at most 50000 characters; prototype keys dropped.
function asObject(raw) {
  if (typeof raw === 'string') {
    const t = raw.trim();
    if (/^a:\d/.test(t)) return unserialize(t);
    if (t[0] === '{' && t.length <= 50000) {
      try { return plain(JSON.parse(t)); } catch (e) { return null; }
    }
    return null;
  }
  return plain(raw);
}

// A copy without a prototype and without keys that would change one when merged; null for non-objects.
function plain(j) {
  if (!j || typeof j !== 'object' || Array.isArray(j)) return null;
  const out = Object.create(null);
  for (const k of Object.keys(j)) if (k !== '__proto__' && k !== 'constructor' && k !== 'prototype') out[k] = j[k];
  return out;
}

module.exports = { unserialize, asObject };
