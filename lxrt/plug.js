// Plugin host. One QuickJS context runs every plugin; plugins are trusted local code.
import * as linkedom from 'linkedom';
import { parseHTML, serialize, escapeHTML, isHidden, onError } from './dom.js';
import { makeURL, URLSearchParams, TextEncoder, makeTextDecoder } from './url.js';
import { Readability, isProbablyReaderable } from '@mozilla/readability';

const N = globalThis.__lx; delete globalThis.__lx;
const { parse, stringify } = JSON;
const URL = makeURL(N.resolve);
const plugins = new Map, waiting = new Map, problems = [];
let seq = 0, loading = null, menuNow = [], libDir = '';
const libs = new Map;
const text = (...a) => a.map(x => x instanceof Error ? `${x}\n${x.stack ?? ''}` : typeof x === 'string' ? x : stringify(x) ?? String(x)).join(' ');
const problem = (who, e) => { problems.unshift({ who, text: text(e).slice(0, 600) }); problems.length = Math.min(problems.length, 20); N.log(`plugin ${who}: ${text(e)}`); };
onError(e => problem('events', e));
const later = (start, id = ++seq) => new Promise((ok, no) => { waiting.set(id, [ok, no]); try { start(id); } catch (e) { waiting.delete(id); no(e); } });

const readStore = name => { try { return parse(N.readFile(`${N.home}plugins/${name}.json`) || '{}'); } catch { return {}; } };
const makeStore = name => {
  let data = readStore(name);
  return {
    get: (k, dflt) => k in data ? data[k] : dflt,
    set(k, v) { if (v === undefined) delete data[k]; else data[k] = v; N.writeFile(`${N.home}plugins/${name}.json`, stringify(data, null, 1)); },
  };
};
const settings = makeStore('_links');
const enabled = p => p.core || !settings.get('disabled', []).includes(p.name);
const active = () => [...plugins.values()].filter(enabled);

const links = {
  version: N.version, platform: N.platform, home: N.home,
  html: escapeHTML,
  parseHTML: h => parseHTML(h).document,
  serialize, isHidden, Readability, isProbablyReaderable,
  log: (...a) => N.log(text(...a)),
  fetch: (url, o = {}) => later(id => N.request(id, String(url), o.body == null ? 'GET' : 'POST', o.body ?? null, o.type ?? 'application/x-www-form-urlencoded') || (() => { throw new Error('Address not allowed'); })())
    .then(x => { if (x.error) throw new Error(x.error); return { status: x.status, url: x.url, headers: x.head, bytes: x.body, text: () => N.utf8(x.body), json: () => parse(N.utf8(x.body)) }; }),
  exec: (argv, o = {}) => later(id => N.exec(id, argv.map(String), Math.min(+o.timeout || 60000, 600000))),   // -> {code, stdout, stderr}
  spawn: argv => N.spawn(argv.map(String)),                               // start a program and forget it
  find: list => { for (const p of [].concat(list)) { const f = N.which(p); if (f) return f; } return null; },
  env: k => N.env(k) ?? '',
  readFile: p => N.readFile(p), readBytes: p => N.readBytes(p), currentPage: () => N.current(), writeFile: (p, data) => N.writeFile(p, data),
  showPath: p => N.showPath(p),                                           // the reverse, for showing to people
  path: p => N.path(p),                                                   // Windows path or file:// URL -> native path
  zipList: p => N.zipList(p), zipRead: (p, name) => N.zipRead(p, name), utf8: b => N.utf8(b),
  page: (title, body) => `<html><head><title>${escapeHTML(title)}</title></head><body>${body}</body></html>`,
  readDir: p => N.readDir(p), rename: (a, b) => N.rename(a, b),
  lib(name) {                                                             // a library file from the lib folder
    if (!libs.has(name)) {
      const code = N.readFile(`${libDir}lib/${name}.js`) ?? N.readFile(`${N.home}plugins/lib/${name}.js`);
      if (code === null) throw new Error(`The library ${name}.js is missing`);
      libs.set(name, N.run(code, name + '.js'));
    }
    return libs.get(name);
  },
  clean(doc, link) {                                                      // make outside HTML safe to show on a plugin page
    for (const e of [...doc.querySelectorAll('script,style,link,meta,base,iframe,frame,frameset,object,embed,form,button,input,select,textarea')]) if (!(e.localName === 'input' && e.getAttribute('type') === 'checkbox' && e.hasAttribute('disabled'))) e.remove();
    for (const e of [...doc.querySelectorAll('[background]')]) e.removeAttribute('background');
    for (const e of [...doc.querySelectorAll('a[href],area[href]')]) {
      const h = e.getAttribute('href').trim(), to = h.startsWith('#') || /^(https?|mailto):/i.test(h) ? h : link?.(h, 'link');
      to ? e.setAttribute('href', to) : e.removeAttribute('href');
    }
    for (const e of [...doc.querySelectorAll('img')]) {
      const s = (e.getAttribute('src') ?? '').trim(), to = /^data:image\//i.test(s) ? s : link?.(s, 'image');
      e.removeAttribute('srcset'); to ? e.setAttribute('src', to) : e.remove();
    }
    return doc;
  },
  body: doc => serialize(doc).replace(/^[\s\S]*?<body[^>]*>|<\/body>[\s\S]*$/gi, ''),
  store: null,
  plugin(def) {
    if (!/^[a-z][a-z0-9-]*$/.test(def.name)) throw new Error('A plugin name needs lower-case letters, digits and dashes');
    def.core = loading?.core; def.file = loading?.file; def.commands ??= [];
    def.store = makeStore(def.name);
    plugins.set(def.name, def);
    return def;
  },
};
Object.assign(globalThis, { links, URL, URLSearchParams, TextEncoder, TextDecoder: makeTextDecoder(N.utf8), console: { log: links.log, warn: links.log, error: links.log } });

const guard = (p, fn, dflt) => { try { return fn(); } catch (e) { problem(p.name, e); return dflt; } };
const context = (url, title) => ({
  url, title, open: u => N.open(String(u)), refresh: () => N.refresh(), message: (t, m) => m === undefined ? N.message('Links', String(t)) : N.message(String(t), String(m)),
});
const finish = (id, r) => {
  if (typeof r === 'string') r = { html: r };
  r ??= { status: 404, html: links.page('Not found', '<h2>Nothing here</h2>') };
  if (r.redirect) return N.reply(id, 302, r.redirect, '', '');
  N.reply(id, r.status ?? 200, '', r.type ?? 'text/html; charset=utf-8', r.bytes ?? r.html ?? r.text ?? '');
};
const oops = (p, e) => { problem(p?.name ?? 'links', e); return links.page('Plugin problem', `<h2>${escapeHTML(p?.title ?? 'This plugin')} ran into a problem</h2><p>${escapeHTML(String(e?.message ?? e).slice(0, 800))}</p><p><a href="plugin://links/plugins">Plugins and messages</a></p>`); };

/* host-only services for the built-in "links" plugin */
const host = { plugins, problems, settings, enabled, N };

const ops = {
  load(file, code, core) {
    loading = { file, core };
    try { N.run(`(function (links, host) { 'use strict';${code}\n})`, file)(links, core ? host : undefined); } catch (e) { problem(file.split(/[\\/]/).pop(), e); }
    loading = null;
  },
  url(url, from) {                       // may this address be answered by a plugin instead?
    for (const p of active()) if (p.url) { const r = guard(p, () => p.url(url, { from })); if (typeof r === 'string' && r !== url) return r; }
    return '';
  },
  script(url, page) { for (const p of active()) if (p.script && guard(p, () => p.script(url, { page })) === false) return false; return true; },
  hooks: () => active().some(p => p.page),
  page(url, html) {
    const list = active().filter(p => p.page);
    const fresh = () => { const d = parseHTML(html).document, b = d.querySelector('base[href]')?.getAttribute('href'); let base = url; try { if (b) base = new URL(b, url).href; } catch {} Object.defineProperties(d, { baseURI: { value: base, configurable: true }, documentURI: { value: url, configurable: true } }); return d; };
    let doc = fresh();
    for (const p of list) {
      const info = { url, fresh };
      const r = guard(p, () => p.page(doc, info));
      if (r?.nodeType === 9) doc = r;
    }
    return serialize(doc);
  },
  libs(dir) { libDir = dir ?? ''; },
  failed: id => finish(id, links.page('Plugin problem', '<h2>A plugin stopped with an error</h2><p><a href="plugin://links/plugins">Plugins and messages</a></p>')),
  handle(id, url, body) {
    let u, p;
    try {
      u = new URL(url); p = plugins.get(u.hostname);
      if (!p || !enabled(p) || !p.handle) return finish(id, links.page('No such plugin', `<h2>No plugin answers ${escapeHTML(url)}</h2><p><a href="plugin://links/plugins">Plugins</a></p>`));
      const q = u.searchParams;
      const form = body == null ? null : new URLSearchParams(body);
      Promise.resolve(p.handle({ post: form ? k => (form.get(k) ?? '').replace(/\r\n?/g, '\n') : null, url: u, path: u.pathname, query: k => q.get(k) ?? '', ...context(url, '') })).then(r => finish(id, r)).catch(e => finish(id, oops(p, e)));
    } catch (e) { finish(id, oops(p, e)); }
  },
  key(key, url, title) {
    for (const p of active()) for (const c of p.commands) if (c.key === key && (!c.when || guard(p, () => c.when(url)))) {
      const r = guard(p, () => c.run(context(url, title)));
      r?.catch?.(e => problem(p.name, e));
      return true;
    }
    return false;
  },
  menu(url) {
    menuNow = active().flatMap(p => p.commands.filter(c => c.title && (!c.when || guard(p, () => c.when(url)))).map(c => ({ p, c })));
    return menuNow.map(({ c }) => [c.title, c.key ?? '']);
  },
  menuRun(i, url, title) { const m = menuNow[i]; if (m) guard(m.p, () => m.c.run(context(url, title)))?.catch?.(e => problem(m.p.name, e)); },
  leave(url, pos) { const p = plugins.get(new URL(url).hostname); if (p?.leave) guard(p, () => p.leave(url, pos)); },
  position(url) { const p = plugins.get(new URL(url).hostname); return p?.position ? guard(p, () => p.position(url), 0) || 0 : 0; },
  loaded(id, x) { const w = waiting.get(id); waiting.delete(id); w?.[0](x); },
};
export default (op, ...args) => ops[op](...args);
