// Books: a plain, distraction-free EPUB reader. Book files stay where they are;
// only the list of books and your place in each are stored.
const { html, page } = links;
const enc = encodeURIComponent;
const books = () => plugin.store.get('books', {});
const save = b => plugin.store.set('books', b);
const open = new Map;                                  // id -> parsed book
const idFor = p => { let h = 5381; for (const c of p) h = (h * 33 ^ c.codePointAt(0)) >>> 0; return h.toString(36); };
const join = (dir, rel) => { const out = []; for (const s of (rel.startsWith('/') ? rel : dir + rel).split('/')) { if (s === '..') out.pop(); else if (s && s !== '.') out.push(s); } return out.join('/'); };
const dirOf = p => p.slice(0, p.lastIndexOf('/') + 1);
const undo = s => { try { return decodeURIComponent(s); } catch { return s; } };
const xml = t => links.parseHTML(`<html><body>${t.replace(/<\?[^>]*\?>|<!DOCTYPE[^>]*>/gi, '').replace(/<([\w:-]+)([^<>]*?)\/>/g, '<$1$2></$1>')}</body></html>`);
const all = (d, name) => [...d.querySelectorAll('*')].filter(e => e.localName.replace(/^.*:/, '').toLowerCase() === name);
const readText = (file, name) => { const b = links.zipRead(file, name); if (!b) throw new Error(`The book has no part called ${name}`); return links.utf8(b).replace(/^\uFEFF/, ''); };

const load = id => {
  if (open.has(id)) return open.get(id);
  const rec = books()[id];
  if (!rec) return null;
  const file = rec.file;
  if (!links.zipList(file)) throw new Error(`Can't open ${file}. It may have been moved or isn't an EPUB.`);
  let enc = null; try { enc = links.zipRead(file, 'META-INF/encryption.xml'); } catch {}
  if (enc && /EncryptedKey|adept|kindle|fairplay/i.test(links.utf8(enc))) throw new Error('This book is copy-protected (DRM), so Links can\'t open it.');
  const opf = all(xml(readText(file, 'META-INF/container.xml')), 'rootfile')[0]?.getAttribute('full-path');
  if (!opf) throw new Error('This EPUB has no contents file.');
  const d = xml(readText(file, opf)), dir = dirOf(opf), items = new Map;
  for (const i of all(d, 'item')) items.set(i.getAttribute('id'), { path: join(dir, undo(i.getAttribute('href') ?? '')), type: i.getAttribute('media-type') ?? '', props: i.getAttribute('properties') ?? '' });
  const spine = all(d, 'itemref').map(r => items.get(r.getAttribute('idref'))).filter(i => i && /html|xml/.test(i.type)).map(i => i.path);
  const meta = n => all(d, n)[0]?.textContent.trim() ?? '';
  const book = { id, file, spine, title: meta('title') || file.split(/[\\/]/).pop(), author: all(d, 'creator').map(e => e.textContent.trim()).join(', '), toc: [] };
  const nav = [...items.values()].find(i => /\bnav\b/.test(i.props)), ncxId = all(d, 'spine')[0]?.getAttribute('toc'), ncx = items.get(ncxId) ?? [...items.values()].find(i => /ncx/.test(i.type));
  try {
    if (nav) {
      const n = links.parseHTML(readText(file, nav.path)), root = [...n.querySelectorAll('nav')].find(e => /toc/.test(e.getAttribute('epub:type') ?? '')) ?? n.querySelector('nav');
      const walk = (ol, depth) => { for (const li of ol?.children ?? []) { const a = [...li.children].find(c => c.localName === 'a'); if (a) book.toc.push({ depth, title: a.textContent.trim(), path: join(dirOf(nav.path), undo(a.getAttribute('href') ?? '')) }); walk([...li.children].find(c => c.localName === 'ol'), depth + 1); } };
      walk(root?.querySelector('ol'), 0);
    } else if (ncx) {
      const walk = (e, depth) => { for (const p of e?.children ?? []) if (p.localName.toLowerCase() === 'navpoint') { const c = [...p.children].find(x => x.localName.toLowerCase() === 'content'), l = [...p.children].find(x => x.localName.toLowerCase() === 'navlabel'); book.toc.push({ depth, title: l?.textContent.trim() ?? '', path: join(dirOf(ncx.path), undo(c?.getAttribute('src') ?? '')) }); walk(p, depth + 1); } };
      walk(all(xml(readText(file, ncx.path)), 'navmap')[0], 0);
    }
  } catch (e) { links.log('epub contents:', e); }
  if (!book.toc.length) book.toc = spine.map((path, i) => ({ depth: 0, title: `Section ${i + 1}`, path }));
  open.set(id, book);
  if (open.size > 4) open.delete(open.keys().next().value);
  return book;
};
const update = (id, change) => { const b = books(); if (b[id]) { Object.assign(b[id], change); save(b); } };
const add = path => {
  const file = links.path(path), id = idFor(file), b = books();
  b[id] ??= { file, at: 0, pos: 0 }; b[id].file = file; save(b);
  open.delete(id);
  const book = load(id);
  update(id, { title: book.title, author: book.author, opened: Date.now() });
  return id;
};
const partURL = (id, i, hash = '') => `plugin://epub/read/${id}/${i}${hash}`;
const target = (book, path) => { const [p, h] = path.split('#'), i = book.spine.indexOf(p); return i < 0 ? null : partURL(book.id, i, h ? '#' + h : ''); };

const library = () => {
  const list = Object.entries(books()).sort((a, b) => (b[1].opened ?? 0) - (a[1].opened ?? 0));
  const rows = list.map(([id, b]) => `<tr><td><a href="plugin://epub/go/${id}"><b>${html(b.title ?? b.file)}</b></a><br>${html(b.author ?? '')}${b.parts ? ` - ${Math.min(100, Math.round((b.at + (b.pos ?? 0)) / b.parts * 100))}% read` : ''}</td><td><a href="plugin://epub/toc/${id}">[Contents]</a> <a href="plugin://epub/remove/${id}">[Remove from list]</a></td></tr>`);
  return page('Books', `<h1>Books</h1><form action="plugin://epub/add" method="get"><input type="text" name="file" size="50"> <input type="submit" value="Open EPUB"></form>
<p><small>Type or paste the path of an .epub file, or a web link to one.</small></p>${rows.length ? `<table cellpadding="6">${rows.join('')}</table>` : '<p>No books yet.</p>'}
<hr><p>Free books: <a href="https://www.gutenberg.org/ebooks/">Project Gutenberg</a>, <a href="https://standardebooks.org/ebooks">Standard Ebooks</a>. EPUB links there open here.</p>`);
};
const contents = id => {
  const b = load(id); if (!b) return;
  return page(`${b.title} - contents`, `<h1>${html(b.title)}</h1><p>${html(b.author)}</p><p><a href="plugin://epub/go/${id}">[Continue reading]</a> <a href="plugin://epub/">[Books]</a></p>${b.toc.map(t => { const u = target(b, t.path); return `${'&nbsp; &nbsp; '.repeat(t.depth)}${u ? `<a href="${html(u)}">${html(t.title)}</a>` : html(t.title)}<br>`; }).join('\n')}`);
};
const chapter = (id, i) => {
  const b = load(id); if (!b || !(i in b.spine)) return;
  const path = b.spine[i], dir = dirOf(path);
  let src = readText(b.file, path).replace(/<([a-z][\w:-]*)([^<>]*?)\/>/gi, (m, t, a) => /^(br|hr|img|input|meta|link|col|wbr|area|base|source)$/i.test(t) ? m : `<${t}${a}></${t}>`);
  const d = links.parseHTML(src);
  for (const e of [...d.querySelectorAll('image')]) { const im = d.createElement('img'); im.setAttribute('src', e.getAttribute('xlink:href') ?? e.getAttribute('href') ?? ''); (e.closest('svg') ?? e).replaceWith(im); }
  links.clean(d, (h, kind) => /^[a-z][\w+.-]*:/i.test(h) ? null : kind === 'image' ? `plugin://epub/file/${id}/${enc(join(dir, undo(h)))}` : target(b, join(dir, undo(h))));
  const rec = books()[id];
  update(id, { at: i, pos: rec.at === i ? rec.pos : 0, parts: b.spine.length, opened: Date.now() });
  const bar = `<p align="center"><small>${i > 0 ? `<a href="${partURL(id, i - 1)}">[Previous]</a> ` : ''}<a href="plugin://epub/toc/${id}">[Contents]</a>${i + 1 < b.spine.length ? ` <a href="${partURL(id, i + 1)}">[Next]</a>` : ' End of book'}</small></p>`;
  return page(`${b.title} - ${i + 1} of ${b.spine.length}`, `${links.body(d)}<hr>${bar}`);
};
const TYPES = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml' };
const download = async url => {
  const r = await links.fetch(url);
  const b = new Uint8Array(r.bytes.slice(0, 2));
  if (r.status >= 400 || b[0] !== 0x50 || b[1] !== 0x4b) throw new Error('That link did not return an EPUB file.');
  const name = undo(new URL(url).pathname.split('/').pop() || 'book').replace(/(\.epub)?(3|\.images|\.noimages)*$/i, '').replace(/[^\w .-]/g, '_').slice(0, 80) || 'book';
  const file = `${links.home}books/${name}-${idFor(url)}.epub`;
  if (!links.writeFile(file, r.bytes)) throw new Error(`Could not save ${file}`);
  return file;
};
const EPUB = /\.epub(3?(\.(no)?images)?)?$/i;
const here = url => /^plugin:\/\/epub\/read\/(\w+)\/(\d+)/.exec(url);
const step = n => c => { const m = here(c.url), b = m && load(m[1]), i = m && +m[2] + n; if (b && i in b.spine) c.open(partURL(m[1], i)); };
const plugin = links.plugin({
  name: 'epub', title: 'Books', version: '1.0', description: 'A plain EPUB reader that remembers your place.',
  commands: [
    { key: 'F5', title: 'Books', run: c => c.open('plugin://epub/') },
    { key: ']', title: 'Next chapter', when: here, run: step(1) }, { key: '[', title: 'Previous chapter', when: here, run: step(-1) },
    { key: 't', title: 'Book contents', when: here, run: c => { const m = here(c.url); if (m) c.open(`plugin://epub/toc/${m[1]}`); } },
  ],
  url(url, { from }) {
    const bare = url.split(/[?#]/)[0];
    if (/^file:/i.test(url) && /\.epub$/i.test(bare) && !/^https?:/i.test(from ?? '')) return `plugin://epub/add?file=${enc(undo(bare))}`;
    if (/^https?:/i.test(url) && EPUB.test(bare)) return `plugin://epub/add?file=${enc(url)}`;
  },
  async handle(req) {
    const [, what, id, ...rest] = req.path.split('/');
    switch (what) {
      case '': return library();
      case 'add': { const f = req.query('file').trim().replace(/^"|"$/g, ''); if (!f) return library(); return { redirect: `plugin://epub/go/${add(/^https?:/i.test(f) ? await download(f) : f)}` }; }
      case 'go': { const b = books()[id]; return b && { redirect: partURL(id, b.at ?? 0) }; }
      case 'toc': return contents(id);
      case 'read': return chapter(id, +rest[0]);
      case 'remove': { const b = books(); delete b[id]; save(b); open.delete(id); return { redirect: 'plugin://epub/' }; }
      case 'file': { const b = load(id), name = undo(rest.join('/')), type = TYPES[name.split('.').pop().toLowerCase()]; const bytes = b && type && links.zipRead(b.file, name); return bytes && { type, bytes }; }
    }
  },
  leave(url, pos) { const m = here(url); if (m && books()[m[1]]?.at === +m[2]) update(m[1], { pos }); },
  position(url) { const m = here(url); return m && !url.includes('#') && books()[m[1]]?.at === +m[2] ? books()[m[1]].pos : 0; },
});
