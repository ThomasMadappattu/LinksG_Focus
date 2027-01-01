// Small URL, URLSearchParams and text-encoding implementations.
// Relative URLs are resolved by Links itself, so scripts see the same result
// as ordinary links do.

const enc = (s, keep) => encodeURIComponent(String(s).toWellFormed())
  .replace(/[!'()~]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase())
  .replace(/%20/g, keep ? '%20' : '+');
const dec = s => {
  s = s.replace(/\+/g, ' ');
  try { return decodeURIComponent(s); } catch { return s; }
};

export class URLSearchParams {
  #list = []; #owner = null;
  constructor(init = '', owner = null) {
    this.#owner = owner;
    if (typeof init === 'string') this._parse(init);
    else if (init instanceof URLSearchParams) this.#list = [...init];
    else if (init?.[Symbol.iterator]) for (const [k, v] of init) this.#list.push([String(k), String(v)]);
    else if (init) for (const k of Object.keys(init)) this.#list.push([k, String(init[k])]);
  }
  _parse(s) {
    this.#list = s.replace(/^\?/, '').split('&').filter(Boolean).map(p => {
      const i = p.indexOf('=');
      return i < 0 ? [dec(p), ''] : [dec(p.slice(0, i)), dec(p.slice(i + 1))];
    });
  }
  #changed() { this.#owner?._setSearch(this.toString()); }
  append(k, v) { this.#list.push([String(k), String(v)]); this.#changed(); }
  delete(k) { this.#list = this.#list.filter(e => e[0] !== String(k)); this.#changed(); }
  get(k) { return this.#list.find(e => e[0] === String(k))?.[1] ?? null; }
  getAll(k) { return this.#list.filter(e => e[0] === String(k)).map(e => e[1]); }
  has(k) { return this.#list.some(e => e[0] === String(k)); }
  set(k, v) {
    const i = this.#list.findIndex(e => e[0] === String(k));
    if (i < 0) this.#list.push([String(k), String(v)]);
    else {
      this.#list[i][1] = String(v);
      this.#list = this.#list.filter((e, j) => j <= i || e[0] !== String(k));
    }
    this.#changed();
  }
  sort() { this.#list.sort((a, b) => a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0); this.#changed(); }
  forEach(fn, self) { for (const [k, v] of this.#list) fn.call(self, v, k, this); }
  get size() { return this.#list.length; }
  *entries() { for (const [k, v] of this.#list) yield [k, v]; }
  *keys() { for (const e of this.#list) yield e[0]; }
  *values() { for (const e of this.#list) yield e[1]; }
  [Symbol.iterator]() { return this.entries(); }
  toString() { return this.#list.map(([k, v]) => enc(k) + '=' + enc(v)).join('&'); }
}

const PORTS = { 'http:': '80', 'https:': '443', 'ftp:': '21' };
const RE = /^([a-z][a-z0-9+.-]*:)(?:(\/\/)(?:([^\/?#@]*)@)?(\[[^\]]*\]|[^\/?#:]*)(?::(\d*))?)?([^?#]*)(\?[^#]*)?(#.*)?$/i;

export function makeURL(resolve) {
  return class URL {
    #p; #params;
    constructor(url, base) {
      url = String(url).trim();
      let full = url;
      if (!/^[a-z][a-z0-9+.-]*:/i.test(url)) {
        if (base === undefined) throw new TypeError('Invalid URL: ' + url);
        full = resolve(String(base), url);
      } else if (/^(https?|ftp):/i.test(url)) full = resolve(url, url) || '';
      this.#set(full || '', url);
      this.#params = new URLSearchParams(this.#p.search, this);
    }
    #set(full, shown) {
      const m = RE.exec(full);
      if (!m || (/^https?:$/i.test(m[1]) && !m[4])) throw new TypeError('Invalid URL: ' + (shown ?? full));
      const protocol = m[1].toLowerCase(), [user = '', pass = ''] = (m[3] || '').split(':');
      this.#p = {
        protocol, slashes: m[2] || '', user, pass, hostname: (m[4] || '').toLowerCase(),
        port: m[5] && m[5] !== PORTS[protocol] ? m[5] : '',
        pathname: (m[6] || (m[2] ? '/' : '')).replace(/ /g, '%20'),
        search: m[7] && m[7] !== '?' ? m[7].replace(/ /g, '%20') : '', hash: m[8] && m[8] !== '#' ? m[8] : '',
      };
    }
    _setSearch(s) { this.#p.search = s ? '?' + s : ''; }
    get href() {
      const p = this.#p, auth = p.user ? p.user + (p.pass ? ':' + p.pass : '') + '@' : '';
      return p.protocol + p.slashes + auth + this.host + p.pathname + p.search + p.hash;
    }
    set href(v) { this.#set(resolve(this.href, String(v)) || String(v)); this.#params._parse(this.#p.search); }
    get protocol() { return this.#p.protocol; } set protocol(v) { this.#p.protocol = String(v).replace(/:?$/, ':'); }
    get username() { return this.#p.user; } set username(v) { this.#p.user = enc(v, 1); }
    get password() { return this.#p.pass; } set password(v) { this.#p.pass = enc(v, 1); }
    get hostname() { return this.#p.hostname; } set hostname(v) { this.#p.hostname = String(v); }
    get port() { return this.#p.port; } set port(v) { this.#p.port = String(v); }
    get host() { return this.#p.hostname + (this.#p.port ? ':' + this.#p.port : ''); }
    set host(v) { [this.#p.hostname, this.#p.port = ''] = String(v).split(':'); }
    get origin() { return PORTS[this.#p.protocol] ? this.#p.protocol + '//' + this.host : 'null'; }
    get pathname() { return this.#p.pathname; } set pathname(v) { this.#p.pathname = String(v).replace(/^(?!\/)/, '/'); }
    get search() { return this.#p.search; }
    set search(v) { v = String(v).replace(/^\?/, ''); this._setSearch(v); this.#params._parse(v); }
    get hash() { return this.#p.hash; }
    set hash(v) { v = String(v).replace(/^#/, ''); this.#p.hash = v ? '#' + v : ''; }
    get searchParams() { return this.#params; }
    toString() { return this.href; }
    toJSON() { return this.href; }
    static canParse(u, b) { try { new URL(u, b); return true; } catch { return false; } }
    static parse(u, b) { try { return new URL(u, b); } catch { return null; } }
    static createObjectURL() { return 'blob:null/unsupported'; }
    static revokeObjectURL() {}
  };
}

export class TextEncoder {
  get encoding() { return 'utf-8'; }
  encode(s = '') {
    const u = unescape(encodeURIComponent(String(s).toWellFormed())), a = new Uint8Array(u.length);
    for (let i = 0; i < u.length; i++) a[i] = u.charCodeAt(i);
    return a;
  }
}
export const makeTextDecoder = utf8 => class TextDecoder {
  constructor(label = 'utf-8') { this.encoding = String(label).toLowerCase(); }
  decode(b) {
    if (!b) return '';
    const a = b instanceof ArrayBuffer ? new Uint8Array(b) : new Uint8Array(b.buffer, b.byteOffset, b.byteLength);
    if (/^utf-?8$/.test(this.encoding)) return utf8(a.slice().buffer);
    let s = ''; for (const c of a) s += String.fromCharCode(c);
    return s;
  }
};
