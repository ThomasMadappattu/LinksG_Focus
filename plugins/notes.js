// Notes: a folder of Markdown files with [[links]], backlinks, tags, search, mind maps,
// text diagrams and an optional AI model running on your own computer.
// The files are ordinary .md files, so an existing Obsidian folder works too.
const { html, page } = links, enc = encodeURIComponent;
const undo = s => { try { return decodeURIComponent(s); } catch { return s; } };
const P = 'plugin://notes';
const DEFAULT = `${links.env('USERPROFILE') || links.env('HOME')}/Documents/Notes`;
const root = () => links.path(plugin.store.get('folder', DEFAULT)).replace(/\/+$/, '');
const ok = p => typeof p === 'string' && p && !p.startsWith('/') && !/[\0\\:]/.test(p) && !p.split('/').some(s => s === '..' || s.startsWith('.'));
const full = p => { if (!ok(p)) throw new Error(`"${p}" isn't a valid note name`); return `${root()}/${p}`; };
const url = (what, p) => `${P}/${what}/${p.split('/').map(enc).join('/')}`;
const nameOf = p => p.split('/').pop().replace(/\.md$/i, '');
const day = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/* ---- index: read each file once, and again when it changes ---- */
let index = new Map, indexRoot = '';
const stripCode = t => t.replace(/^(```|~~~)[\s\S]*?^\1[^\n]*$/gm, '').replace(/`[^`\n]*`/g, '');
const scan = () => {
  if (indexRoot !== root()) { index = new Map; indexRoot = root(); }
  const seen = new Set;
  const walk = (dir, depth) => {
    for (const e of links.readDir(`${root()}/${dir}`) ?? []) {
      if (e.name.startsWith('.')) continue;
      const p = dir + e.name;
      if (e.dir) { if (depth < 12) walk(p + '/', depth + 1); continue; }
      seen.add(p);
      const old = index.get(p);
      if (old && old.time === e.time && old.size === e.size) continue;
      const n = { path: p, time: e.time, size: e.size, md: /\.(md|markdown)$/i.test(p), text: '', links: [], tags: [] };
      if (n.md && e.size < 4e6) {
        n.text = links.readFile(full(p)) ?? '';
        const t = stripCode(n.text);
        n.links = [...t.matchAll(/!?\[\[([^\]|#\n]+)/g)].map(m => m[1].trim());
        n.tags = [...new Set([...t.matchAll(/(?:^|[\s(])#([\p{L}_][\p{L}\p{N}_/-]*)/gu)].map(m => m[1].toLowerCase()).concat((/^---\n[\s\S]*?^tags:\s*\[?([^\]\n]*)/m.exec(n.text)?.[1] ?? '').split(/[,\s]+/).filter(Boolean).map(x => x.replace(/^#|["']/g, '').toLowerCase())))];
      }
      index.set(p, n);
    }
  };
  walk('', 0);
  for (const p of index.keys()) if (!seen.has(p)) index.delete(p);
  return index;
};
const notes = () => [...scan().values()].filter(n => n.md);
const find = target => {                    // resolve [[target]] the way Obsidian does: exact path, then file name
  const t = target.replace(/^\.?\//, '').toLowerCase(), want = [t, t + '.md'];
  let hit = null;
  for (const p of index.keys()) {
    const l = p.toLowerCase();
    if (want.includes(l)) return p;
    if (!t.includes('/') && want.includes(l.split('/').pop()) && (!hit || p.length < hit.length)) hit = p;
  }
  return hit;
};
const backlinks = p => notes().filter(n => n.path !== p && n.links.some(l => find(l) === p));

/* ---- diagrams as text ---- */
const treeLines = n => {                    // -> { lines, at }: a left-to-right tree
  const label = n.text;
  if (!n.children.length) return { lines: [label], at: 0 };
  const kids = n.children.map(treeLines), lines = [], heads = [];
  for (const k of kids) { heads.push(lines.length + k.at); lines.push(...k.lines); }
  const first = heads[0], last = heads.at(-1), at = heads.length === 1 ? first : (first + last) >> 1, pad = ' '.repeat([...label].length);
  return { at, lines: lines.map((l, i) => {
    const head = heads.includes(i), inside = i > first && i < last;
    let j = heads.length === 1 && head ? '─' : i === first && head ? '┌' : i === last && head ? '└' : head ? '├' : inside ? '│' : ' ';
    if (i === at) j = heads.length === 1 ? '─' : { '┌': '┬', '└': '┴', '├': '┼', '│': '┤' }[j] ?? j;
    return `${i === at ? label + ' ─' : pad + '  '}${j}${head ? '─ ' : '  '}${l}`;
  }) };
};
const outline = rows => {                   // [[depth, text], ...] -> tree
  const top = { text: '', children: [] }, stack = [[-1, top]];
  for (const [d, text] of rows) { while (stack.length > 1 && stack.at(-1)[0] >= d) stack.pop(); const n = { text, children: [] }; stack.at(-1)[1].children.push(n); stack.push([d, n]); }
  return top;
};
const plain = s => s.replace(/!?\[\[([^\]|]*\|)?([^\]]*)\]\]/g, '$2').replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/[*_`~=]{1,3}/g, '').trim();
const cut = (s, n = 48) => [...s].length > n ? [...s].slice(0, n - 1).join('') + '…' : s;
const mindmap = src => {
  const rows = src.split('\n').slice(1).filter(l => l.trim() && !/^\s*(%%|::)/.test(l)).map(l => [l.search(/\S/), l.trim().replace(/^[\w-]*(\(\(|\{\{|\)\)|\[|\(|\))(.*?)(\)\)|\}\}|\(\(|\]|\)|\()$/, '$2').replace(/^["`]+|["`]+$/g, '')]);
  return outline(rows).children.map(n => treeLines(n).lines.join('\n')).join('\n\n');
};
const pie = src => {
  const rows = [...src.matchAll(/^\s*"([^"]+)"\s*:\s*([\d.]+)/gm)].map(m => [m[1], +m[2]]), sum = rows.reduce((a, r) => a + r[1], 0) || 1, w = Math.max(...rows.map(r => r[0].length), 1), t = /title\s+(.*)/.exec(src)?.[1];
  return (t ? t + '\n\n' : '') + rows.map(([k, v]) => `${k.padEnd(w)}  ${'█'.repeat(Math.round(v / sum * 40)).padEnd(40)} ${(v / sum * 100).toFixed(1)}%`).join('\n');
};
const diagram = src => {
  const kind = src.replace(/^\s*(%%.*\n\s*|---[\s\S]*?---\s*)*/, '').split(/\s/)[0];
  try { return `<pre>${html(kind === 'mindmap' ? mindmap(src.trim()) : kind === 'pie' ? pie(src) : links.lib('notes-lib').mermaid(src.trim()))}</pre>`; }
  catch (e) { return `<pre>${html(src)}</pre><p><small>This kind of diagram can't be drawn as text (${html(cut(String(e?.message ?? e), 120))}).</small></p>`; }
};

/* ---- Markdown ---- */
const render = (text, dir = '', folder) => {               // folder: for a file outside the notes folder
  scan();
  text = text.replace(/^---\n([\s\S]*?)\n---(\n|$)/, '');
  const { marked } = links.lib('notes-lib');
  const wiki = {
    name: 'wiki', level: 'inline', start: s => s.search(/!?\[\[/),
    tokenizer(s) { const m = /^(!?)\[\[([^\]|#\n]*)(#[^\]|\n]*)?(?:\|([^\]\n]*))?\]\]/.exec(s); if (m) return { type: 'wiki', raw: m[0], embed: !!m[1], to: m[2].trim(), hash: m[3] ?? '', label: m[4] }; },
    renderer(t) {
      if (!t.to) return html(t.label ?? t.hash.slice(1));
      const p = find(t.to);
      if (t.embed && p && /\.(png|jpe?g|gif|webp)$/i.test(p)) return `<img src="vault:${enc(p)}" alt="${html(t.label ?? t.to)}">`;
      return p ? `<a href="vault:${enc(p)}">${html(t.label ?? t.to + t.hash.replace('#', ' > '))}</a>` : `<a href="missing:${enc(t.to)}">${html(t.label ?? t.to)} (new)</a>`;
    },
  };
  const tag = {
    name: 'tag', level: 'inline', start: s => s.search(/#[\p{L}_]/u),
    tokenizer(s, before) { const m = /^#([\p{L}_][\p{L}\p{N}_/-]*)/u.exec(s); if (m) return { type: 'tag', raw: m[0], tag: m[1] }; },
    renderer: t => `<a href="tag:${enc(t.tag.toLowerCase())}">#${html(t.tag)}</a>`,
  };
  const mark = { name: 'mark', level: 'inline', start: s => s.indexOf('=='), tokenizer(s) { const m = /^==([^=\n]+)==/.exec(s); if (m) return { type: 'mark', raw: m[0], text: m[1] }; }, renderer: t => `<b>${html(t.text)}</b>` };
  const out = new marked.Marked({ gfm: true, extensions: undefined, async: false }).use({
    extensions: [wiki, tag, mark],
    renderer: {
      code({ text, lang }) { return /^(mermaid|mindmap)/.test(lang ?? '') ? diagram(lang.startsWith('mindmap') && !/^\s*mindmap/.test(text) ? 'mindmap\n' + text : text) : `<pre>${html(text)}</pre>`; },
      checkbox: ({ checked }) => checked ? '[x] ' : '[ ] ',
      blockquote({ tokens }) { const b = this.parser.parse(tokens).replace(/^<p>\[!(\w+)\]\s*/, (m, k) => `<p><b>${k[0].toUpperCase() + k.slice(1).toLowerCase()}</b> `); return `<blockquote>${b}</blockquote>`; },
    },
  }).parse(text);
  const d = links.parseHTML(`<html><body>${out}</body></html>`);
  links.clean(d, (h, kind) => {
    const m = /^(vault|missing|tag):(.*)$/.exec(h), v = m && undo(m[2]);
    if (m?.[1] === 'vault') return kind === 'image' ? url('file', v) : /\.(md|markdown)$/i.test(v) ? url('n', v) : null;
    if (m?.[1] === 'missing') return kind === 'link' ? `${P}/new?title=${enc(v)}` : null;
    if (m?.[1] === 'tag') return kind === 'link' ? `${P}/tag/${enc(v)}` : null;
    if (/^[a-z][\w+.-]*:/i.test(h)) return null;
    if (folder) { const f = undo(h.split('#')[0]); return kind === 'link' && /\.(md|markdown)$/i.test(f) ? `${P}/open?file=${enc(f.startsWith('/') ? f : folder + f)}` : null; }
    const p = find(undo(h.split('#')[0])) ?? find(dir + undo(h.split('#')[0]));
    return p ? (kind === 'image' ? url('file', p) : /\.(md|markdown)$/i.test(p) ? url('n', p) : null) : null;
  });
  for (const e of [...d.querySelectorAll('table')]) { e.setAttribute('cellpadding', '5'); for (const c of [...e.querySelectorAll('th')]) c.innerHTML = `<b>${c.innerHTML}</b>`; }
  return links.body(d);
};

/* ---- pages ---- */
const bar = '<p><small><a href="plugin://notes/">[Notes]</a> <a href="plugin://notes/today">[Today]</a> <a href="plugin://notes/ask">[Ask]</a> <a href="plugin://notes/settings">[Settings]</a></small></p>';
const row = n => `<li><a href="${url('n', n.path)}">${html(nameOf(n.path))}</a> <small>${html(n.path.includes('/') ? n.path.slice(0, n.path.lastIndexOf('/')) + ' - ' : '')}${day(new Date(n.time))}</small></li>`;
const home = () => {
  const list = notes().sort((a, b) => b.time - a.time), tags = new Map;
  for (const n of list) for (const t of n.tags) tags.set(t, (tags.get(t) ?? 0) + 1);
  return page('Notes', `<h1>Notes</h1><form action="${P}/search" method="get"><input type="text" name="q" size="40"> <input type="submit" value="Search"></form>
<form action="${P}/new" method="get"><input type="text" name="title" size="40"> <input type="submit" value="New note"></form>
${list.length ? `<h2>Recent</h2><ul>${list.slice(0, 25).map(row).join('')}</ul>${list.length > 25 ? `<p><a href="${P}/all">All ${list.length} notes</a></p>` : ''}` : `<p>No notes yet. They will be saved in <code>${html(links.showPath(root()))}</code>.</p>`}
${tags.size ? `<h2>Tags</h2><p>${[...tags].sort((a, b) => b[1] - a[1]).slice(0, 60).map(([t, c]) => `<a href="${P}/tag/${enc(t)}">#${html(t)}</a> ${c}`).join(' &nbsp; ')}</p>` : ''}<hr>${bar}`);
};
const view = p => {
  const n = scan().get(p); if (!n?.md) return;
  const back = backlinks(p), first = /^(?:---\n[\s\S]*?\n---\n)?\s*# +(.*)/.exec(n.text)?.[1];
  return page(nameOf(p), `${first && plain(first) === nameOf(p) ? '' : `<h1>${html(nameOf(p))}</h1>`}${render(n.text, p.slice(0, p.lastIndexOf('/') + 1))}<hr>
${back.length ? `<p><small>Linked from: ${back.map(b => `<a href="${url('n', b.path)}">${html(nameOf(b.path))}</a>`).join(', ')}</small></p>` : ''}
<p><small><a href="${url('edit', p)}">[Edit]</a> <a href="${url('map', p)}">[Mind map]</a> <a href="${url('ai', p)}">[AI]</a> <a href="${url('delete', p)}">[Delete]</a> <a href="plugin://notes/">[Notes]</a></small></p>`);
};
const editor = (p, text, time, note = '') => page(`Edit ${nameOf(p)}`, `<form action="${P}/save" method="post"><p><b>${html(nameOf(p))}</b></p>${note}
<input type="hidden" name="p" value="${html(p)}"><input type="hidden" name="time" value="${time}">
<textarea name="text" cols="84" rows="28">${html(text)}</textarea><p><input type="submit" value="Save"> &nbsp; <a href="${time ? url('n', p) : P + '/'}">[Cancel]</a></p></form>
<p><small>Ctrl+S saves. Markdown works here; link notes with [[Name]] and tag them with #tag. For a drawing, use a code block marked mermaid or mindmap.</small></p>`);
const edit = p => { const n = scan().get(p); return n?.md ? editor(p, n.text.replace(/\r\n/g, '\n'), n.time) : ok(p) ? editor(p, `# ${nameOf(p)}\n\n`, 0) : undefined; };
const safeName = t => t.replace(/\.md$/i, '').replace(/[\\:*?"<>|#^[\]\0]/g, ' ').split('/').map(s => s.trim().replace(/^\.+/, '')).filter(Boolean).join('/').slice(0, 150);
const newNote = t => { const s = safeName(t); if (!s) return home(); scan(); const p = find(s) ?? `${s}.md`; return { redirect: url(index.has(p) ? 'n' : 'edit', p) }; };
const save = f => {
  const p = f('p'), time = +f('time'), text = f('text');
  full(p); if (!/\.(md|markdown)$/i.test(p)) throw new Error('Notes must be .md files');
  const now = scan().get(p);
  if (now && now.time !== time) return editor(p, text, now.time, `<p><b>This note changed on disk while you were editing.</b> Nothing has been saved yet. The version on disk is below; saving replaces it with your text.</p><pre>${html(cut(now.text, 4000))}</pre>`);
  if (!links.writeFile(full(p), now?.text.includes('\r\n') ? text.replace(/\n/g, '\r\n') : text)) throw new Error(`Could not save ${full(p)}`);
  return { redirect: url('n', p) };
};
const search = q => {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean); if (!words.length) return home();
  const hits = notes().map(n => { const t = n.text.toLowerCase(), name = n.path.toLowerCase(); return { n, score: words.every(w => t.includes(w) || name.includes(w)) ? words.reduce((s, w) => s + (name.includes(w) ? 20 : 0) + Math.min(t.split(w).length - 1, 10), 0) : 0 }; }).filter(h => h.score).sort((a, b) => b.score - a.score).slice(0, 50);
  const show = n => { const i = Math.max(0, n.text.toLowerCase().indexOf(words[0]) - 60); return html(n.text.slice(i, i + 200).replace(/\s+/g, ' ')); };
  return page(`Search: ${q}`, `<h1>${hits.length} note${hits.length === 1 ? '' : 's'} for "${html(q)}"</h1>${hits.map(({ n }) => `<p><a href="${url('n', n.path)}"><b>${html(nameOf(n.path))}</b></a><br>${show(n)}</p>`).join('')}<hr>${bar}`);
};
const map = p => {
  const n = scan().get(p); if (!n?.md) return;
  const rows = [[-1, nameOf(p)]]; let level = 0, fence = false;
  for (const l of n.text.split('\n')) {
    if (/^\s*(```|~~~)/.test(l)) { fence = !fence; continue; } if (fence) continue;
    let m; if ((m = /^(#{1,6})\s+(.*)/.exec(l))) { level = m[1].length; if (!(level === 1 && plain(m[2]) === nameOf(p))) rows.push([level * 100, cut(plain(m[2]))]); }
    else if ((m = /^(\s*)([-*+]|\d+[.)])\s+(.*)/.exec(l))) rows.push([level * 100 + 1 + m[1].replace(/\t/g, '    ').length, cut(plain(m[3].replace(/^\[.\]\s*/, '')))]);
  }
  const near = { text: nameOf(p), children: [] }, out = [...new Set(n.links.map(find).filter(x => x && x !== p && /\.md$/i.test(x)))], back = backlinks(p);
  const group = (text, list) => list.length && near.children.push({ text, children: list.slice(0, 40).map(x => ({ text: cut(nameOf(x)), children: [] })) });
  group('links to', out); group('linked from', back.map(b => b.path));
  return page(`Map of ${nameOf(p)}`, `<h1>${html(nameOf(p))}</h1><h2>Contents</h2><pre>${html(treeLines(outline(rows).children[0]).lines.join('\n'))}</pre>${near.children.length ? `<h2>Links</h2><pre>${html(treeLines(near).lines.join('\n'))}</pre><p>${[...new Set([...out, ...back.map(b => b.path)])].map(x => `<a href="${url('n', x)}">${html(nameOf(x))}</a>`).join(' &nbsp; ')}</p>` : ''}<hr><p><small><a href="${url('n', p)}">[Back to the note]</a></small></p>`);
};

/* ---- local AI: any server with the OpenAI-style API (Ollama, LM Studio, llama.cpp) ---- */
const aiBase = () => plugin.store.get('ai', 'http://127.0.0.1:11434/v1').replace(/\/+$/, '');
const isLocal = u => { try { return /^(localhost|127\.|\[::1\]|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(new URL(u).hostname); } catch { return false; } };
const models = async () => { const r = await links.fetch(`${aiBase()}/models`); if (r.status !== 200) throw new Error(`The AI server answered ${r.status}`); return (r.json().data ?? []).map(m => m.id); };
const chat = async (system, user) => {
  const model = plugin.store.get('model', '') || (await models().catch(() => { throw new Error(`No AI server answered at ${aiBase()}. Start Ollama (or another local server), or check the address in Notes settings.`); }))[0];
  if (!model) throw new Error('The AI server has no models. With Ollama, run for example: ollama pull llama3.2');
  const r = await links.fetch(`${aiBase()}/chat/completions`, { type: 'application/json', body: JSON.stringify({ model, stream: false, temperature: 0.3, messages: [{ role: 'system', content: system }, { role: 'user', content: user }] }) });
  if (r.status !== 200) throw new Error(`The AI server answered ${r.status}: ${cut(r.text(), 300)}`);
  return (r.json().choices?.[0]?.message?.content ?? '').replace(/<think>[\s\S]*?<\/think>/g, '').trim();
};
const LIMIT = 12000, BE = 'You help with the user\'s personal notes. Use only what the notes say; if they do not contain the answer, say so. Answer briefly in Markdown.';
const JOBS = {
  summary: ['Summarize', () => 'Summarize this note in a few bullet points.'],
  tasks: ['Find tasks', () => 'List every task or open question in this note as a Markdown checklist.'],
  tags: ['Suggest tags', () => 'Suggest up to 6 short tags for this note, written like #tag, on one line.'],
  related: ['Suggest links', p => `Which of these other notes are related to this one? Answer only with [[Name]] links and a few words on why.\n\nOther notes:\n${notes().filter(n => n.path !== p).sort((a, b) => b.time - a.time).slice(0, 200).map(n => nameOf(n.path)).join('\n')}`],
  mindmap: ['Draw a mind map', () => 'Turn this note into a Mermaid mindmap. Answer only with one ```mermaid code block that starts with the word mindmap and uses indentation for levels. Keep labels short.'],
};
const aiMenu = p => page(`AI: ${nameOf(p)}`, `<h1>${html(nameOf(p))}</h1><p>${Object.entries(JOBS).map(([k, [t]]) => `<a href="${url('run', p)}?job=${k}">[${t}]</a>`).join(' ')}</p>
<form action="${P}/askone" method="post"><input type="hidden" name="p" value="${html(p)}"><input type="text" name="q" size="50"> <input type="submit" value="Ask about this note"></form>
<p><small>Uses the model at ${html(aiBase())}. ${isLocal(aiBase()) ? 'Your notes stay on your own network.' : `<b>That is not a local address, so the note will be sent to ${html(aiBase())}.</b>`} An answer can take a minute or more.</small></p><p><small><a href="${url('n', p)}">[Back to the note]</a></small></p>`);
const answer = (title, md, p) => page(title, `<h1>${html(title)}</h1>${render(md)}<hr>${p ? `<form action="${P}/append" method="post"><input type="hidden" name="p" value="${html(p)}"><input type="hidden" name="text" value="${html(md.replace(/\n/g, '\u2028'))}"><input type="submit" value="Add this to the note"></form><p><small><a href="${url('n', p)}">[Back to the note]</a></small></p>` : bar}<p><small>Written by an AI model; check it before relying on it.</small></p>`);
const runJob = async (p, job) => { const n = scan().get(p), j = JOBS[job]; if (!n?.md || !j) return; return answer(`${j[0]}: ${nameOf(p)}`, await chat(BE, `${j[1](p)}\n\nNote "${nameOf(p)}":\n\n${n.text.slice(0, LIMIT)}`), p); };
const askOne = async f => { const p = f('p'), n = scan().get(p); if (!n?.md) return; return answer(f('q'), await chat(BE, `Question: ${f('q')}\n\nNote "${nameOf(p)}":\n\n${n.text.slice(0, LIMIT)}`), p); };
const STOP = new Set('the and for are was were what when where which who how why does did with from that this have has had about into your you can could should would there their them then than'.split(' '));
const askAll = async q => {
  const words = [...new Set(q.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? [])].filter(w => !STOP.has(w));
  const best = notes().map(n => { const t = n.text.toLowerCase(), name = n.path.toLowerCase(); return { n, s: words.reduce((s, w) => s + (name.includes(w) ? 8 : 0) + Math.min(t.split(w).length - 1, 5), 0) }; }).filter(x => x.s).sort((a, b) => b.s - a.s).slice(0, 6).map(x => x.n);
  if (!best.length) return page('Ask', `<h1>${html(q)}</h1><p>No notes mention any of those words.</p>${bar}`);
  const text = best.map(n => `Note "${nameOf(n.path)}":\n${n.text.slice(0, LIMIT / best.length)}`).join('\n\n---\n\n');
  return answer(q, `${await chat(BE + ' Mention the notes you used as [[Name]] links.', `Question: ${q}\n\n${text}`)}\n\n*Notes read: ${best.map(n => `[[${nameOf(n.path)}]]`).join(', ')}*`);
};
const append = f => { const p = f('p'), n = scan().get(p); if (!n?.md) return; if (!links.writeFile(full(p), `${n.text.replace(/\s*$/, '')}\n\n${f('text').replace(/\u2028/g, '\n')}\n`)) throw new Error('Could not save the note'); return { redirect: url('n', p) }; };
const settings = async (msg = '') => {
  let list = null, why = ''; try { list = await models(); } catch (e) { why = String(e.message ?? e); }
  const now = plugin.store.get('model', '');
  return page('Notes settings', `<h1>Notes settings</h1>${msg}<form action="${P}/settings" method="post"><table cellpadding="4">
<tr><td>Notes folder</td><td><input type="text" name="folder" size="55" value="${html(links.showPath(root()))}"></td></tr>
<tr><td>AI server</td><td><input type="text" name="ai" size="55" value="${html(aiBase())}"></td></tr>
<tr><td>AI model</td><td>${list ? `<select name="model"><option value="">First available</option>${list.map(m => `<option${m === now ? ' selected' : ''}>${html(m)}</option>`).join('')}</select>` : `<input type="text" name="model" size="30" value="${html(now)}"> <small>No answer from the server (${html(why)}).</small>`}</td></tr></table>
<p><input type="submit" value="Save"></p></form><p><small>Usual addresses: Ollama http://127.0.0.1:11434/v1, LM Studio http://127.0.0.1:1234/v1, llama.cpp http://127.0.0.1:8080/v1. An Obsidian folder works as the notes folder.</small></p>${bar}`);
};
const saveSettings = f => {
  for (const k of ['folder', 'model']) plugin.store.set(k, f(k).trim() || undefined);
  if (/^https?:\/\//.test(f('ai').trim())) plugin.store.set('ai', f('ai').trim());
  return settings('<p><b>Saved.</b></p>');
};

/* ---- web clipper and outside files ---- */
const toMarkdown = (node, base) => {
  const inline = n => [...n.childNodes].map(c => {
    if (c.nodeType === 3) return c.data.replace(/\s+/g, ' ');
    if (c.nodeType !== 1 || links.isHidden(c)) return '';
    const t = inline(c), k = c.localName;
    if (k === 'br') return '\n'; if (/^(b|strong)$/.test(k) && t.trim()) return `**${t.trim()}**`; if (/^(i|em)$/.test(k) && t.trim()) return `*${t.trim()}*`; if (k === 'code') return `\`${t}\``;
    if (k === 'a' && c.getAttribute('href') && t.trim()) { try { return `[${t.trim().replace(/[[\]]/g, '')}](${new URL(c.getAttribute('href'), base).href})`; } catch { return t; } }
    return k === 'img' || k === 'script' || k === 'style' ? '' : t;
  }).join('');
  const BLOCKS = /^(p|div|section|article|main|h[1-6]|ul|ol|li|blockquote|pre|table|hr|header|footer|figure|figcaption|center|form|dl|dd|dt|body)$/;
  const block = (n, pre) => {
    let out = '', run = '';
    const flush = () => { const t = run.replace(/ *\n */g, '\n').trim(); if (t) out += `${t}\n\n`; run = ''; };
    let i = 0;
    for (const c of n.childNodes) {
      const k = c.localName;
      if (c.nodeType !== 1 || !BLOCKS.test(k)) { const w = { childNodes: [c] }; if (c.nodeType === 1 && c.querySelector?.('p,div,ul,ol,h1,h2,h3,table')) { flush(); out += block(c); } else run += inline(w); continue; }
      flush();
      if (/^h[1-6]$/.test(k)) out += `${'#'.repeat(+k[1])} ${inline(c).trim()}\n\n`; else if (k === 'pre') out += `\`\`\`\n${c.textContent.replace(/\n$/, '')}\n\`\`\`\n\n`; else if (k === 'hr') out += '---\n\n';
      else if (k === 'ul' || k === 'ol') { let j = 0; for (const li of c.children) out += `${k === 'ol' ? ++j + '.' : '-'} ${block(li).trim().replace(/\n\n+/g, '\n').replace(/\n/g, '\n  ')}\n`; out += '\n'; }
      else if (k === 'blockquote') out += block(c).trim().replace(/^/gm, '> ') + '\n\n';
      else if (k === 'table') { for (const [r, tr] of [...c.querySelectorAll('tr')].entries()) { const cells = [...tr.children].map(x => inline(x).trim().replace(/\|/g, '/').replace(/\n/g, ' ')); out += `| ${cells.join(' | ')} |\n${r ? '' : `|${cells.map(() => ' - |').join('')}\n`}`; } out += '\n'; } else out += block(c);
    }
    flush(); return out;
  };
  return block(node).replace(/\n{3,}/g, '\n\n').trim();
};
const clip = c => {
  const h = links.currentPage(); if (!h || !/^https?:/.test(c.url)) { c.message('Notes', 'Open a web page first.'); return; }
  const d = links.parseHTML(h), title = safeName(d.title || c.title || 'Web page').replace(/\//g, '-').slice(0, 100) || 'Web page';
  scan(); let p = `Clippings/${title}.md`, i = 2; while (index.has(p)) p = `Clippings/${title} ${i++}.md`;
  const md = `---\nsource: ${c.url}\nsaved: ${day()}\n---\n\n${toMarkdown(d.body, c.url)}\n`;
  c.message('Notes', links.writeFile(full(p), md) ? `Saved as ${p}` : 'Could not save the page.');
};
const viewFile = f => { const p = links.path(f); if (!/\.(md|markdown)$/i.test(p)) return; const t = links.readFile(p); if (t === null) throw new Error(`Can't read ${p}`); return page(nameOf(p), `${render(t, '', p.replace(/[^/]*$/, ''))}<hr><p><small>${html(links.showPath(p))}</small></p>`); };

const at = (u, what) => u.startsWith(`${P}/${what}/`) ? undo(u.slice(`${P}/${what}/`.length).split(/[?#]/)[0]) : null;
const onNote = u => at(u, 'n');
const plugin = links.plugin({
  name: 'notes', title: 'Notes', version: '1.0', description: 'Markdown notes with links, tags, search, mind maps, diagrams and a local AI model.',
  commands: [
    { key: 'F12', title: 'Notes', run: c => c.open(`${P}/`) },
    { key: 'e', title: 'Edit this note', when: onNote, run: c => c.open(url('edit', onNote(c.url))) },
    { key: 'm', title: 'Mind map of this note', when: onNote, run: c => c.open(url('map', onNote(c.url))) },
    { key: 'i', title: 'AI for this note', when: onNote, run: c => c.open(url('ai', onNote(c.url))) },
    { key: 'w', title: 'Save this page to Notes', when: u => /^https?:/.test(u), run: clip },
  ],
  url(u, { from }) {
    const bare = u.split(/[?#]/)[0];
    if (/^file:/i.test(u) && /\.(md|markdown)$/i.test(bare) && !/^https?:/i.test(from ?? '')) return `${P}/open?file=${enc(undo(bare))}`;
  },
  async handle(req) {
    const what = req.path.split('/')[1] ?? '', p = undo(req.path.slice(what.length + 2)), f = req.post;
    if (f) switch (what) { case 'save': return save(f); case 'append': return append(f); case 'askone': return askOne(f); case 'ask': return askAll(f('q')); case 'settings': return saveSettings(f);
      case 'delete': { const n = scan().get(f('p')); if (n?.md) { if (!links.rename(full(n.path), `${root()}/.trash/${Date.now()}-${n.path.replace(/\//g, '-')}`)) throw new Error('Could not move the note'); } return { redirect: `${P}/` }; } }
    switch (what) {
      case '': return home();
      case 'all': return page('All notes', `<h1>All notes</h1><ul>${notes().sort((a, b) => a.path.localeCompare(b.path)).map(row).join('')}</ul>${bar}`);
      case 'n': return view(p); case 'edit': return edit(p); case 'map': return map(p); case 'ai': return scan().get(p)?.md && aiMenu(p); case 'run': return runJob(p, req.query('job'));
      case 'delete': return scan().get(p)?.md && page('Delete note', `<h2>Delete ${html(nameOf(p))}?</h2><p>It moves to the .trash folder inside your notes folder.</p><form action="${P}/delete" method="post"><input type="hidden" name="p" value="${html(p)}"><input type="submit" value="Delete"> <a href="${url('n', p)}">[Keep]</a></form>`);
      case 'new': return newNote(req.query('title')); case 'today': return newNote(`Daily/${day()}`); case 'search': return search(req.query('q').trim());
      case 'tag': return page(`#${p}`, `<h1>#${html(p)}</h1><ul>${notes().filter(n => n.tags.some(t => t === p || t.startsWith(p + '/'))).map(row).join('')}</ul>${bar}`);
      case 'ask': return page('Ask', `<h1>Ask your notes</h1><form action="${P}/ask" method="post"><input type="text" name="q" size="50"> <input type="submit" value="Ask"></form><p><small>Picks the notes that match best and asks the model at ${html(aiBase())}.${isLocal(aiBase()) ? '' : ' <b>That is not a local address: those notes will be sent there.</b>'}</small></p>${bar}`);
      case 'settings': return settings(); case 'open': return viewFile(req.query('file'));
      case 'file': { const t = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' }[p.split('.').pop().toLowerCase()], b = t && links.readBytes(full(p)); return b && { type: t, bytes: b }; }
    }
  },
});
