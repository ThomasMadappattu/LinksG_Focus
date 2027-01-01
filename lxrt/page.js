// Environment for scripts on web pages. Runs inside one QuickJS context per page.
// The C side (lx.c) calls the function returned by this script; page scripts never see it.
import * as linkedom from 'linkedom';
import { parseHTML, serialize, clickable, hasListener, onError, isHidden } from './dom.js';
import { makeURL, URLSearchParams, TextEncoder, makeTextDecoder } from './url.js';

const N = globalThis.__lx; delete globalThis.__lx;     // native functions, private to this file
const G = globalThis, { stringify, parse } = JSON;
const URL = makeURL(N.resolve);
const log = (...a) => N.log(a.map(x => { try { return typeof x === 'string' ? x : x instanceof Error ? x + '\n' + x.stack : stringify(x) ?? String(x); } catch { return String(x); } }).join(' '));

let doc, win, loc, base, output = '', writing = null, settled = false;
let ids = new Map, idOf = new WeakMap, nextId = 1;

/* ---- errors ---- */
const fail = e => {
  log('error:', e?.stack ? `${e}\n${e.stack}` : e);
  try { win?.dispatchEvent(Object.assign(new linkedom.Event('error'), { error: e, message: String(e?.message ?? e) })); } catch {}
};
onError(fail);
const attempt = fn => { try { return fn(); } catch (e) { fail(e); } };

/* ---- timers ---- */
const timers = new Map; let timerId = 0;
const MIN_REPEAT = 100;
const addTimer = (fn, ms, args, repeat) => {
  ms = Math.max(+ms || 0, repeat ? MIN_REPEAT : 0);
  timers.set(++timerId, { fn, args, at: Date.now() + ms, every: repeat ? ms : 0 });
  return timerId;
};
const runTimers = () => {
  const now = Date.now();
  const due = [...timers].filter(([, t]) => t.at <= now).sort((a, b) => a[1].at - b[1].at).slice(0, 200);
  for (const [id, t] of due) {
    if (!timers.has(id)) continue;
    if (t.every) t.at = now + t.every; else timers.delete(id);
    attempt(() => typeof t.fn === 'function' ? t.fn.apply(G, t.args) : N.run(String(t.fn), 'timer'));
  }
};
const nextTimer = () => { let m = -1; for (const t of timers.values()) if (m < 0 || t.at < m) m = t.at; return m < 0 ? -1 : Math.max(0, m - Date.now()); };

/* ---- events ---- */
class UIEvent extends linkedom.Event { constructor(t, i = {}) { super(t, i); this.view = G; this.detail = i.detail ?? 0; } }
class MouseEvent extends UIEvent {
  constructor(t, i = {}) {
    super(t, i);
    for (const k of ['clientX', 'clientY', 'pageX', 'pageY', 'screenX', 'screenY', 'button', 'buttons']) this[k] = i[k] ?? 0;
    for (const k of ['ctrlKey', 'shiftKey', 'altKey', 'metaKey']) this[k] = !!i[k];
    this.relatedTarget = i.relatedTarget ?? null;
  }
}
class KeyboardEvent extends UIEvent {
  constructor(t, i = {}) { super(t, i); this.key = i.key ?? ''; this.code = i.code ?? ''; this.keyCode = this.which = i.keyCode ?? 0; for (const k of ['ctrlKey', 'shiftKey', 'altKey', 'metaKey', 'repeat']) this[k] = !!i[k]; }
}
class SubmitEvent extends linkedom.Event { constructor(t, i = {}) { super(t, i); this.submitter = i.submitter ?? null; } }
const compiled = new WeakMap;
const bindInline = (type, target) => {           // onclick="..." and friends
  const name = 'on' + type;
  for (let el = target; el; el = el.parentNode ?? null) {
    const code = el.getAttribute?.(name);
    if (!code) continue;
    const seen = compiled.get(el) ?? compiled.set(el, {}).get(el);
    if (seen[name] === code) continue;
    if (seen[name + '!']) el.removeEventListener(type, seen[name + '!']);
    seen[name] = code;
    const fn = attempt(() => N.func(code));
    if (!fn) continue;
    fn._inline = true; seen[name + '!'] = fn;
    el.addEventListener(type, fn);
  }
};
const fire = (target, type, Cls = linkedom.Event, init = {}) => {
  bindInline(type, target.nodeType === 1 ? target : null);
  return target.dispatchEvent(new Cls(type, { bubbles: true, cancelable: true, ...init }));
};
const emitter = C => class extends (C ?? Object) {
  addEventListener(t, f, o) { linkedom.EventTarget.prototype.addEventListener.call(this, t, f, o); }
  removeEventListener(t, f, o) { linkedom.EventTarget.prototype.removeEventListener.call(this, t, f, o); }
  dispatchEvent(e) { try { this['on' + e.type]?.(e); } catch (x) { fail(x); } return linkedom.EventTarget.prototype.dispatchEvent.call(this, e); }
};

/* ---- network: same-origin, or servers that allow everyone ---- */
const pending = new Map; let reqId = 0;
const abs = u => new URL(u, base).href;
const request = (url, { method = 'GET', body = null, type = '' } = {}, done) => {
  const id = ++reqId;
  pending.set(id, done);
  if (!N.request(id, url, method, body, type)) { pending.delete(id); timersSoon(() => done({ error: 'Blocked' })); }
  return id;
};
const timersSoon = fn => addTimer(fn, 0, [], false);
const mayRead = (url, head) => {
  const o = new URL(url).origin;
  if (o === loc.origin && o !== 'null') return true;
  const allow = /^access-control-allow-origin:\s*(\S+)/im.exec(head)?.[1];
  return allow === '*' || (loc.origin !== 'null' && allow === loc.origin);
};
class Headers {
  #m = new Map;
  constructor(h) { if (h instanceof Headers) h.forEach((v, k) => this.set(k, v)); else if (h?.[Symbol.iterator]) for (const [k, v] of h) this.append(k, v); else if (h) for (const k of Object.keys(h)) this.set(k, h[k]); }
  append(k, v) { k = k.toLowerCase(); this.#m.set(k, this.#m.has(k) ? this.#m.get(k) + ', ' + v : String(v)); }
  set(k, v) { this.#m.set(k.toLowerCase(), String(v)); } get(k) { return this.#m.get(k.toLowerCase()) ?? null; }
  has(k) { return this.#m.has(k.toLowerCase()); } delete(k) { this.#m.delete(k.toLowerCase()); }
  forEach(f) { this.#m.forEach((v, k) => f(v, k, this)); } entries() { return this.#m.entries(); }
  keys() { return this.#m.keys(); } values() { return this.#m.values(); } [Symbol.iterator]() { return this.#m.entries(); }
}
const parseHead = head => { const h = new Headers; for (const l of head.split(/\r?\n/)) { const m = /^([^:\s]+):\s*(.*)$/.exec(l); if (m && !/^set-cookie/i.test(m[1])) h.append(m[1], m[2]); } return h; };
const encodeBody = (body, headers) => {
  if (body == null) return [null, ''];
  let type = headers.get('content-type') || '';
  if (body instanceof URLSearchParams) type ||= 'application/x-www-form-urlencoded';
  else if (body instanceof FormData) { type = 'application/x-www-form-urlencoded'; body = new URLSearchParams([...body].map(([k, v]) => [k, String(v)])); }
  else if (typeof body !== 'string' && (body instanceof ArrayBuffer || ArrayBuffer.isView(body))) body = new G.TextDecoder().decode(body);
  return [String(body), type || 'text/plain;charset=UTF-8'];
};
class Response {
  #buf;
  constructor(buf = '', init = {}) {
    this.#buf = typeof buf === 'string' ? new TextEncoder().encode(buf).buffer : buf ?? new ArrayBuffer(0);
    this.status = init.status ?? 200; this.statusText = init.statusText ?? ''; this.ok = this.status >= 200 && this.status < 300;
    this.headers = new Headers(init.headers); this.url = init.url ?? ''; this.redirected = !!init.redirected; this.type = 'basic'; this.bodyUsed = false; this.body = null;
  }
  async arrayBuffer() { this.bodyUsed = true; return this.#buf; }
  async text() { this.bodyUsed = true; return N.utf8(this.#buf); }
  async json() { return parse(await this.text()); }
  async blob() { return new Blob([this.#buf], { type: this.headers.get('content-type') ?? '' }); }
  clone() { return new Response(this.#buf, this); }
  static json(d, i) { return new Response(stringify(d), i); } static error() { return new Response('', { status: 0 }); }
}
class Request { constructor(u, i = {}) { this.url = abs(u?.url ?? u); this.method = (i.method ?? u?.method ?? 'GET').toUpperCase(); this.headers = new Headers(i.headers ?? u?.headers); this.body = i.body ?? u?.body ?? null; this.signal = i.signal; } clone() { return new Request(this); } }
const fetch = (input, init) => new Promise((ok, no) => {
  const r = new Request(input, init), [body, type] = encodeBody(r.body, r.headers);
  if (r.signal?.aborted) return no(new DOMException('Aborted', 'AbortError'));
  r.signal?.addEventListener('abort', () => no(new DOMException('Aborted', 'AbortError')));
  request(r.url, { method: r.method, body, type }, x => {
    if (x.error) return no(new TypeError('Failed to fetch: ' + x.error));
    if (!mayRead(x.url, x.head)) return no(new TypeError('Failed to fetch: blocked by same-origin rule'));
    ok(new Response(x.body, { status: x.status, headers: parseHead(x.head), url: x.url, redirected: x.url !== r.url }));
  });
});
class XMLHttpRequest extends emitter() {
  static { Object.assign(this, { UNSENT: 0, OPENED: 1, HEADERS_RECEIVED: 2, LOADING: 3, DONE: 4 }); }
  readyState = 0; status = 0; statusText = ''; responseText = ''; response = ''; responseType = ''; responseURL = ''; timeout = 0; withCredentials = false; upload = new (emitter());
  UNSENT = 0; OPENED = 1; HEADERS_RECEIVED = 2; LOADING = 3; DONE = 4;
  #r; #h = new Headers; #gone = false; #head = new Headers;
  open(m, u) { this.#r = { method: m.toUpperCase(), url: abs(u) }; this.#gone = false; this.#state(1); }
  setRequestHeader(k, v) { this.#h.set(k, v); } overrideMimeType() {}
  getResponseHeader(k) { return this.#head.get(k); } getAllResponseHeaders() { return [...this.#head].map(([k, v]) => `${k}: ${v}\r\n`).join(''); }
  #state(n) { this.readyState = n; this.dispatchEvent(new linkedom.Event('readystatechange')); }
  abort() { this.#gone = true; this.dispatchEvent(new linkedom.Event('abort')); }
  send(b) {
    const [body, type] = encodeBody(b, this.#h);
    request(this.#r.url, { method: this.#r.method, body, type }, x => {
      if (this.#gone) return;
      const bad = x.error || !mayRead(x.url, x.head);
      if (!bad) {
        this.status = x.status; this.responseURL = x.url; this.#head = parseHead(x.head);
        if (this.responseType === 'arraybuffer') this.response = x.body;
        else { const t = N.utf8(x.body); if (/^(text)?$/.test(this.responseType)) this.responseText = this.response = t; else this.response = this.responseType === 'json' ? attempt(() => parse(t)) ?? null : parseHTML(t).document; }
      }
      this.#state(4);
      for (const t of [bad ? 'error' : 'load', 'loadend']) this.dispatchEvent(new linkedom.Event(t));
    });
  }
}
class Blob { #p; constructor(p = [], o = {}) { this.#p = p; this.type = o.type ?? ''; } get size() { return this.#p.reduce((n, x) => n + (x.length ?? x.byteLength ?? 0), 0); } async text() { return this.#p.map(x => typeof x === 'string' ? x : N.utf8(x instanceof ArrayBuffer ? x : x.buffer)).join(''); } async arrayBuffer() { return new TextEncoder().encode(await this.text()).buffer; } }
class FormData {
  #l = [];
  constructor(form, submitter) { if (form) for (const e of form.elements) { if (!e.name || e.disabled || (/^(checkbox|radio)$/.test(e.type) && !e.checked) || (/^(submit|button|image|reset)$/.test(e.type) && e !== submitter)) continue; if (e.localName === 'select') e.selectedOptions.length ? e.selectedOptions.forEach(o => this.append(e.name, o.value)) : e.type === 'select-one' && e.options[0] && this.append(e.name, e.value); else this.append(e.name, e.value); } }
  append(k, v) { this.#l.push([String(k), v]); } set(k, v) { this.delete(k); this.append(k, v); } delete(k) { this.#l = this.#l.filter(e => e[0] !== k); }
  get(k) { return this.#l.find(e => e[0] === k)?.[1] ?? null; } getAll(k) { return this.#l.filter(e => e[0] === k).map(e => e[1]); } has(k) { return this.#l.some(e => e[0] === k); }
  forEach(f) { this.#l.forEach(([k, v]) => f(v, k, this)); } entries() { return this.#l[Symbol.iterator](); } keys() { return this.#l.map(e => e[0])[Symbol.iterator](); } values() { return this.#l.map(e => e[1])[Symbol.iterator](); } [Symbol.iterator]() { return this.entries(); }
}
class DOMException extends Error { constructor(m, n = 'Error') { super(m); this.name = n; } }
class AbortSignal extends emitter() { aborted = false; reason; throwIfAborted() { if (this.aborted) throw this.reason; } static timeout(ms) { const c = new AbortController; addTimer(() => c.abort(), ms, [], false); return c.signal; } }
class AbortController { signal = new AbortSignal; abort(r) { if (this.signal.aborted) return; this.signal.aborted = true; this.signal.reason = r ?? new DOMException('Aborted', 'AbortError'); this.signal.dispatchEvent(new linkedom.Event('abort')); } }

/* ---- storage: kept until Links closes ---- */
const storage = persist => {
  const data = new Map(persist ? parse(N.storage(loc.origin) || '[]') : []);
  const save = () => persist && N.storage(loc.origin, stringify([...data]));
  const api = {
    getItem: k => data.get(String(k)) ?? null, setItem(k, v) { data.set(String(k), String(v)); save(); },
    removeItem(k) { data.delete(String(k)); save(); }, clear() { data.clear(); save(); }, key: i => [...data.keys()][i] ?? null,
  };
  return new Proxy(api, {
    get: (t, k) => k === 'length' ? data.size : k in t ? t[k] : data.get(k), set(t, k, v) { api.setItem(k, v); return true; },
    has: (t, k) => k in t || data.has(k), deleteProperty(t, k) { api.removeItem(k); return true; },
    ownKeys: () => [...data.keys()], getOwnPropertyDescriptor: (t, k) => data.has(k) ? { value: data.get(k), enumerable: true, configurable: true, writable: true } : undefined,
  });
};

/* ---- location and history ---- */
const go = (u, replace) => {
  const t = new URL(u, base), here = loc.href.split('#')[0];
  if (/^javascript:/i.test(t.href)) { N.run(decodeURIComponent(t.href.slice(11)), 'javascript:'); return; }
  if (t.hash && t.href.split('#')[0] === here) { setHere(t.href); timersSoon(() => win.dispatchEvent(new linkedom.Event('hashchange'))); return; }
  N.navigate(t.href, replace ? 1 : 0);
};
const setHere = u => { loc = new URL(u); };
const location = {};
for (const k of ['href', 'protocol', 'host', 'hostname', 'port', 'pathname', 'search', 'hash'])
  Object.defineProperty(location, k, { enumerable: true, get: () => loc[k], set(v) { if (k === 'href') return go(v); const u = new URL(loc.href); u[k] = v; go(u.href); } });
Object.defineProperty(location, 'origin', { enumerable: true, get: () => loc.origin });
Object.assign(location, { assign: u => go(u), replace: u => go(u, 1), reload: () => N.navigate(loc.href, 2), toString: () => loc.href });
let histState = null;
const history = {
  get state() { return histState; }, get length() { return 1; }, scrollRestoration: 'auto',
  pushState(s, t, u) { histState = s; if (u != null) { const n = new URL(u, base); if (n.origin === loc.origin) setHere(n.href); } }, replaceState(s, t, u) { this.pushState(s, t, u); },
  back() { N.navigate('', 3); }, forward() { N.navigate('', 4); }, go(n) { if (!n) location.reload(); else n < 0 ? this.back() : this.forward(); },
};

/* ---- forms ---- */
const submitForm = (form, submitter) => {
  const attr = n => submitter?.getAttribute?.('form' + n) ?? form.getAttribute(n);
  const method = (attr('method') || 'get').toLowerCase(), url = new URL(attr('action') || loc.href, base);
  if (/^javascript:/i.test(url.href)) return go(url.href);
  const data = new URLSearchParams([...new FormData(form, submitter)].map(([k, v]) => [k, String(v)])).toString();
  if (method === 'post') N.navigate(url.href, 5, data);
  else { url.search = data; url.hash = ''; N.navigate(url.href, 0); }
};
const requestSubmit = (form, submitter) => { if (fire(form, 'submit', SubmitEvent, { submitter })) submitForm(form, submitter); };

/* ---- scripts ---- */
const JS_TYPE = /^\s*(|(text|application)\/(x-)?(java|ecma)script.*)\s*$/i;
const queue = [], started = new WeakSet; let waiting = null, phase = 'loading';
const isClassic = s => JS_TYPE.test(s.getAttribute('type') ?? '');   // modules are skipped, so nomodule fallbacks run
const execute = (el, code, name) => {
  doc._current = el; writing = { el };
  attempt(() => N.run(code, name));
  writing = null; doc._current = null;
};
const enqueue = el => {
  if (started.has(el) || !isClassic(el)) return;
  started.add(el);
  const src = el.getAttribute('src');
  if (!src) { if (el.textContent.trim()) queue.push({ el, code: el.textContent, name: loc.href + ' (inline)', order: 0 }); return; }
  let url; try { url = abs(src); } catch { return; }
  const job = { el, url, name: url, order: phase !== 'loading' ? 0 : el.hasAttribute('async') ? 2 : el.hasAttribute('defer') ? 1 : 0 };
  const done = ok => timersSoon(() => { attempt(() => el['on' + (ok ? 'load' : 'error')]?.(new linkedom.Event(ok ? 'load' : 'error'))); el.dispatchEvent(new linkedom.Event(ok ? 'load' : 'error')); });
  job.done = done;
  if (!N.allowScript(url)) { done(false); return; }
  queue.push(job);
  request(url, {}, x => { if (x.error || x.status >= 400) job.failed = true; else job.code = N.utf8(x.body); });
};
const pump = () => {          // run whatever is ready, keeping document order
  for (;;) {
    if (phase === 'loading') queue.sort((a, b) => a.order - b.order);
    const i = queue.findIndex(j => j.code !== undefined || j.failed);
    if (i < 0) break;
    if (i > 0 && queue[i].order < 2 && !(phase !== 'loading')) break;
    const [j] = queue.splice(i, 1);
    if (!j.failed) execute(j.el, j.code, j.name);
    j.done?.(!j.failed);
  }
  if (!queue.length && phase === 'loading') {
    phase = 'interactive'; doc._ready = 'interactive';
    fire(doc, 'readystatechange'); fire(doc, 'DOMContentLoaded');
    timersSoon(() => {
      phase = 'complete'; doc._ready = 'complete'; fire(doc, 'readystatechange');
      const on = doc.body?.getAttribute('onload'); if (on) attempt(() => N.func(on)?.call(G));
      win.dispatchEvent(new linkedom.Event('load')); attempt(() => typeof G.onload === 'function' && G.onload(new linkedom.Event('load')));
      win.dispatchEvent(new linkedom.Event('pageshow'));
    });
  }
};
const scanInserted = root => { if (root?.localName === 'script') enqueue(root); else root?.querySelectorAll?.('script').forEach(enqueue); };

/* ---- window ---- */
const installWindow = html => {
  win = parseHTML(html);
  doc = win.document;
  const baseTag = doc.querySelector('base[href]');
  base = baseTag ? new URL(baseTag.getAttribute('href'), loc.href).href : loc.href;
  for (const k of Object.keys(linkedom)) if (/^(HTML|SVG|[A-Z])/.test(k) && !(k in G)) G[k] = linkedom[k];
  for (const k of ['addEventListener', 'removeEventListener', 'dispatchEvent']) G[k] = win[k];
  const hide = (o, m) => { for (const k of Object.keys(m)) Object.defineProperty(o, k, { value: m[k], writable: true, configurable: true, enumerable: true }); };
  class Observer { constructor(cb) { this.cb = cb; } observe(el) { timersSoon(() => this.cb([{ target: el, isIntersecting: true, intersectionRatio: 1, contentRect: el.getBoundingClientRect?.(), boundingClientRect: el.getBoundingClientRect?.() }], this)); } unobserve() {} disconnect() {} takeRecords() { return []; } }
  const mq = q => Object.assign(new (emitter()), { media: q, matches: /prefers-reduced-motion:\s*reduce|min-width:\s*\d{1,3}(\.\d+)?px/.test(q), addListener() {}, removeListener() {} });
  hide(G, {
    window: G, self: G, top: G, parent: G, frames: G, document: doc, length: 0, name: '', closed: false, opener: null, origin: loc.origin,
    history, navigator: { userAgent: N.agent, appName: 'Netscape', appVersion: '5.0', platform: 'Links', vendor: '', language: 'en-US', languages: ['en-US', 'en'], onLine: true, cookieEnabled: true, doNotTrack: '1', maxTouchPoints: 0, hardwareConcurrency: 1, webdriver: false, sendBeacon: () => true, userActivation: { isActive: true, hasBeenActive: true } },
    screen: { width: 1024, height: 768, availWidth: 1024, availHeight: 768, colorDepth: 24, pixelDepth: 24 },
    innerWidth: 1024, innerHeight: 768, outerWidth: 1024, outerHeight: 768, devicePixelRatio: 1, scrollX: 0, scrollY: 0, pageXOffset: 0, pageYOffset: 0, screenX: 0, screenY: 0,
    setTimeout: (f, ms, ...a) => addTimer(f, ms, a, false), setInterval: (f, ms, ...a) => addTimer(f, ms, a, true),
    clearTimeout: id => { timers.delete(id); }, clearInterval: id => { timers.delete(id); },
    requestAnimationFrame: f => addTimer(() => f(performance.now()), 16, [], false), cancelAnimationFrame: id => { timers.delete(id); },
    requestIdleCallback: f => addTimer(() => f({ didTimeout: false, timeRemaining: () => 50 }), 1, [], false), cancelIdleCallback: id => { timers.delete(id); },
    fetch, XMLHttpRequest, Headers, Request, Response, FormData, Blob, File: class extends Blob {}, URL, URLSearchParams, AbortController, AbortSignal, DOMException, TextEncoder, TextDecoder: makeTextDecoder(N.utf8),
    UIEvent, MouseEvent, PointerEvent: MouseEvent, KeyboardEvent, SubmitEvent, FocusEvent: UIEvent, TouchEvent: UIEvent, WheelEvent: MouseEvent, MessageEvent: class extends linkedom.Event { constructor(t, i = {}) { super(t, i); this.data = i.data; } }, PopStateEvent: linkedom.Event, HashChangeEvent: linkedom.Event, ErrorEvent: linkedom.Event, StorageEvent: linkedom.Event,
    IntersectionObserver: Observer, ResizeObserver: Observer, PerformanceObserver: class { observe() {} disconnect() {} }, matchMedia: mq,
    getComputedStyle: el => new Proxy(el?.style ?? {}, { get: (t, k) => k === 'getPropertyValue' ? p => t[p] || t.getPropertyValue?.(p) || '' : k === 'display' ? (el && isHidden(el) ? 'none' : t.display || 'block') : t[k] ?? '' }),
    localStorage: storage(true), sessionStorage: storage(false),
    alert: m => N.message(String(m)), confirm: m => { log('confirm() answered No:', m); return false; }, prompt: () => null, print() {}, stop() {}, focus() {}, blur() {}, close() {}, scroll() {}, scrollTo() {}, scrollBy() {}, moveTo() {}, resizeTo() {}, getSelection: () => ({ toString: () => '', rangeCount: 0, removeAllRanges() {}, addRange() {}, getRangeAt() { return doc.createRange(); } }),
    open: u => { if (u) go(u); return null; }, postMessage: (d, o) => { timersSoon(() => win.dispatchEvent(Object.assign(new linkedom.Event('message'), { data: d, origin: loc.origin, source: G }))); },
    reportError: fail, isSecureContext: loc.protocol === 'https:', crossOriginIsolated: false,
    structuredClone: v => v === undefined ? v : parse(stringify(v)),
    crypto: { getRandomValues(a) { const b = new Uint8Array(N.random(a.byteLength)); new Uint8Array(a.buffer, a.byteOffset, a.byteLength).set(b); return a; }, randomUUID() { const h = [...new Uint8Array(N.random(16))].map((b, i) => (i === 6 ? b & 15 | 64 : i === 8 ? b & 63 | 128 : b).toString(16).padStart(2, '0')).join(''); return h.replace(/^(.{8})(.{4})(.{4})(.{4})/, '$1-$2-$3-$4-'); } },
    console: Object.fromEntries('log info warn error debug trace dir table group groupEnd groupCollapsed time timeEnd timeLog count assert'.split(' ').map(k => [k, /^(log|info|warn|error|debug)$/.test(k) ? (...a) => log(k + ':', ...a) : () => {}])),
    CSS: { supports: () => false, escape: s => String(s).replace(/[^\w-]/g, c => '\\' + c) },
    customElements: win.customElements, MutationObserver: win.MutationObserver, DOMParser: linkedom.DOMParser, Image: function (w, h) { return doc.createElement('img'); },
    Node: linkedom.Node ?? G.Node, scheduler: undefined, trustedTypes: undefined, Intl: G.Intl ?? {
      DateTimeFormat: class { format(d) { return new Date(d ?? Date.now()).toLocaleString(); } resolvedOptions() { return { timeZone: 'UTC', locale: 'en-US' }; } formatToParts() { return []; } },
      NumberFormat: class { format(n) { return Number(n).toLocaleString(); } resolvedOptions() { return { locale: 'en-US' }; } }, PluralRules: class { select(n) { return n === 1 ? 'one' : 'other'; } }, Collator: class { compare(a, b) { return a < b ? -1 : a > b ? 1 : 0; } },
    },
  });
  G.performance ??= { now: () => Date.now() }; for (const k of ['mark', 'measure', 'clearMarks', 'clearMeasures']) attempt(() => { G.performance[k] ??= () => {}; });
  attempt(() => { G.performance.getEntriesByType ??= () => []; G.performance.getEntriesByName ??= () => []; G.performance.timing ??= { navigationStart: Date.now() }; });
  delete G.scheduler; delete G.trustedTypes;
  Object.defineProperty(G, 'location', { get: () => location, set: v => go(v), configurable: false, enumerable: true });

  const list = sel => ({ get: () => { const l = [...doc.querySelectorAll(sel)]; l.item = i => l[i] ?? null; l.namedItem = n => l.find(e => e.id === n || e.getAttribute('name') === n) ?? null; for (const e of l) { const n = e.getAttribute('name'); if (n && !(n in l)) l[n] = e; } return l; }, configurable: true });
  doc._ready = 'loading';
  Object.defineProperties(doc, {
    location: { get: () => location, set: v => go(v) }, URL: { get: () => loc.href }, documentURI: { get: () => loc.href }, baseURI: { get: () => base },
    domain: { get: () => loc.hostname, set() {} }, referrer: { value: N.referrer }, readyState: { get: () => doc._ready }, currentScript: { get: () => doc._current ?? null },
    cookie: { get: () => N.cookies(loc.href), set: v => { N.cookies(loc.href, String(v)); } }, defaultView: { value: G }, characterSet: { value: 'UTF-8' }, charset: { value: 'UTF-8' }, compatMode: { value: 'CSS1Compat' },
    activeElement: { get: () => doc._active ?? doc.body }, visibilityState: { value: 'visible' }, hidden: { value: false }, scrollingElement: { get: () => doc.documentElement }, styleSheets: { value: [] },
    forms: list('form'), images: list('img'), links: list('a[href],area[href]'), scripts: list('script'), anchors: list('a[name]'), contentType: { value: 'text/html' }, lastModified: { value: '' },
    fonts: { value: { ready: Promise.resolve(), load: () => Promise.resolve([]), addEventListener() {}, check: () => true } }, implementation: { value: { createHTMLDocument: t => parseHTML(`<!doctype html><html><head><title>${t ?? ''}</title></head><body></body></html>`).document, hasFeature: () => true } },
    write: { value: (...a) => write(a.join('')) }, writeln: { value: (...a) => write(a.join('') + '\n') }, open: { value: () => doc }, close: { value() {} }, hasFocus: { value: () => true }, execCommand: { value: () => false },
    getElementsByName: { value: n => [...doc.querySelectorAll('[name]')].filter(e => e.getAttribute('name') === n) }, elementFromPoint: { value: () => doc.body },
  });
  const El = linkedom.HTMLElement.prototype, own = (C, m) => Object.defineProperties(linkedom[C].prototype, m);
  Object.defineProperties(El, {
    click: { value() { activate(this); }, configurable: true, writable: true },
    insertAdjacentHTML: { value: El.insertAdjacentHTML, configurable: true, writable: true },
  });
  const link = { href: { get() { const h = this.getAttribute('href'); if (h == null) return ''; try { return abs(h); } catch { return h; } }, set(v) { this.setAttribute('href', String(v)); }, configurable: true } };
  for (const k of ['protocol', 'host', 'hostname', 'port', 'pathname', 'search', 'hash', 'origin']) link[k] = { get() { try { return new URL(this.href)[k]; } catch { return ''; } }, set(v) { try { const u = new URL(this.href); u[k] = v; this.href = u.href; } catch {} }, configurable: true };
  for (const C of ['HTMLAnchorElement', 'HTMLAreaElement']) own(C, link);
  for (const C of ['HTMLImageElement', 'HTMLScriptElement', 'HTMLIFrameElement']) own(C, { src: { get() { const h = this.getAttribute('src'); if (h == null) return ''; try { return abs(h); } catch { return h; } }, set(v) { this.setAttribute('src', String(v)); }, configurable: true } });
  own('HTMLImageElement', { complete: { value: true, configurable: true }, naturalWidth: { value: 1, configurable: true }, naturalHeight: { value: 1, configurable: true }, decode: { value: () => Promise.resolve(), configurable: true } });
  own('HTMLIFrameElement', { contentWindow: { value: null, configurable: true }, contentDocument: { value: null, configurable: true } });
  own('HTMLCanvasElement', { getContext: { value: () => null, configurable: true, writable: true } });
  own('HTMLFormElement', { submit: { value() { submitForm(this); }, configurable: true, writable: true }, requestSubmit: { value(s) { requestSubmit(this, s); }, configurable: true, writable: true }, reset: { value() {}, configurable: true, writable: true } });
  // scripts added by other scripts
  new win.MutationObserver(recs => { for (const r of recs) for (const n of r.addedNodes) if (n.nodeType === 1) scanInserted(n); pump(); }).observe(doc, { childList: true, subtree: true });
};
const write = html => {
  const t = doc.createElement('div'); t.innerHTML = html;
  const nodes = [...t.childNodes], at = writing?.el;
  if (at?.parentNode) { at.after(...nodes); writing.el = nodes.at(-1) ?? at; } else (doc.body ?? doc.documentElement).append(...nodes);
  for (const n of nodes) if (n.nodeType === 1) scanInserted(n);
};

/* ---- what Links calls ---- */
const TAGS = new Set(['a', 'button', 'input', 'select', 'textarea', 'summary']);
const number = el => {
  if (!TAGS.has(el.localName) && !clickable.has(el) && !el.hasAttribute('onclick') && el.getAttribute('role') !== 'button') return 0;
  if (el === doc.body || el === doc.documentElement) return 0;
  let id = idOf.get(el);
  if (!id) { idOf.set(el, id = nextId++); }
  ids.set(id, el);
  return id;
};
const render = () => { ids.clear(); return serialize(doc, { number, scripts: true, full: true }); };
const setNative = (el, k, v) => { let p = Object.getPrototypeOf(el); while (p && !Object.getOwnPropertyDescriptor(p, k)) p = Object.getPrototypeOf(p); Object.getOwnPropertyDescriptor(p, k)?.set?.call(el, v); };
const sync = forms => {                    // copy what the user typed into the DOM
  for (const [id, kind, value, state] of forms ?? []) {
    const el = ids.get(id);
    if (!el) continue;
    let changed = false;
    if (kind === 'check') { if (el.checked !== !!state) { setNative(el, 'checked', !!state); changed = true; } }
    else if (kind === 'select') { if (el.options.length && el.selectedIndex !== state) { el.selectedIndex = state; changed = true; } }
    else if (el.value.replace(/\r\n?/g, '\n') !== value.replace(/\r\n?/g, '\n')) { setNative(el, 'value', value); changed = true; }
    if (changed) { fire(el, 'input'); fire(el, 'change'); }
  }
};
const activate = el => {                   // returns true if Links should do nothing more
  const at = { button: 0, detail: 1 };
  fire(el, 'mousedown', MouseEvent, at); fire(el, 'mouseup', MouseEvent, at);
  if (el.localName === 'input' && /^(checkbox|radio)$/.test(el.type)) { fire(el, 'click', MouseEvent, at); return false; }
  if (!fire(el, 'click', MouseEvent, at)) return true;
  if (el.localName === 'summary') { const d = el.parentNode; if (d?.localName === 'details') d.open = !d.open; return true; }
  const a = el.closest('a[href]');
  if (a) {
    const h = a.getAttribute('href').trim();
    if (/^javascript:/i.test(h)) { const s = h.slice(11); let c = s; try { c = decodeURIComponent(s); } catch {} attempt(() => N.run(c, 'javascript:')); return true; }
    if (h === '#' || h === '') return true;
    if (a !== el || el._byScript) { go(a.href); return true; }
    return false;
  }
  if (el.form && (el.localName === 'button' || el.localName === 'input')) {
    if (/^(submit|image)$/.test(el.type)) { requestSubmit(el.form, el); return true; }
    if (el.type === 'reset') return false;
  }
  return !(el.localName === 'textarea' || el.localName === 'select' || (el.localName === 'input' && !/^(button|submit|image)$/.test(el.type)));
};
const state = () => {
  const next = nextTimer();
  return [next, pending.size, queue.length, phase];
};
const ops = {
  init(url, html) { loc = new URL(url); installWindow(html); doc.querySelectorAll('script').forEach(enqueue); pump(); },
  timer() { runTimers(); pump(); },
  loaded(id, x) { const d = pending.get(id); pending.delete(id); if (d) attempt(() => d(x)); pump(); },
  skip() { for (const j of queue) if (j.code === undefined) j.failed = true; pump(); },  // stop waiting for slow scripts
  click(id) { const el = ids.get(id); return el ? activate(el) : false; },
  submit(id) { const el = ids.get(id); if (!el) return false; if (!fire(el, 'keydown', KeyboardEvent, { key: 'Enter', keyCode: 13 })) return true; fire(el, 'keyup', KeyboardEvent, { key: 'Enter', keyCode: 13 }); if (el.form) { requestSubmit(el.form, el.form.querySelector('button:not([type]),[type=submit]')); } return true; },
  render() { return render(); },
  state,
};
export default (op, forms, ...args) => { if (doc) sync(forms); return ops[op](...args); };
