// YouTube: search and read about videos in Links, play them in mpv.
// Needs yt-dlp and mpv (and deno, which yt-dlp uses for YouTube).
const { html, page } = links, ID = /^[A-Za-z0-9_-]{11}$/;
const winget = links.env('LOCALAPPDATA') + '/Microsoft/WinGet/Links/';
const YTDLP = () => links.find([plugin.store.get('ytdlp', 'yt-dlp'), winget + 'yt-dlp.exe']);
const MPV = () => links.find([plugin.store.get('mpv', 'mpv'), winget + 'mpv.exe', links.env('PROGRAMFILES') + '/MPV Player/mpv.exe', links.env('PROGRAMFILES') + '/mpv/mpv.exe', links.env('LOCALAPPDATA') + '/Programs/mpv/mpv.exe', links.env('LOCALAPPDATA') + '/Programs/MPV Player/mpv.exe']);
const cache = new Map;
const clock = s => { if (!s) return 'live or unknown length'; s = Math.round(s); const h = s / 3600 | 0, m = (s % 3600) / 60 | 0, x = String(s % 60).padStart(2, '0'); return h ? `${h}:${String(m).padStart(2, '0')}:${x}` : `${m}:${x}`; };
const form = (q = '') => `<form action="plugin://youtube/" method="get"><input type="text" name="q" size="45" value="${html(q)}"> <input type="submit" value="Search"></form><hr>`;
const missing = what => page('YouTube', `${form()}<h2>${what} isn't installed</h2><p>On Windows, use the Start menu entry <b>Install video support</b>, or run:</p><pre>winget install -e --id shinchiro.mpv
winget install -e --id yt-dlp.yt-dlp
winget install -e --id DenoLand.Deno</pre><p>Then restart Links.</p>`);
const idOf = url => {
  const u = new URL(url), h = u.hostname.replace(/^(www|m|music)\./, ''), parts = u.pathname.split('/').filter(Boolean);
  let id = null;
  if (h === 'youtu.be') id = parts[0];
  else if (h === 'youtube.com' || h === 'youtube-nocookie.com') id = /^(shorts|live|embed)$/.test(parts[0]) ? parts[1] : u.searchParams.get('v');
  else return undefined;
  return id && ID.test(id) ? id : null;
};
const ytdlp = async args => {
  const exe = YTDLP();
  if (!exe) return null;
  const r = await links.exec([exe, '--ignore-config', '--no-warnings', ...args], { timeout: 90000 });
  if (/^(null)?$/.test(r.stdout.trim()) && r.stderr.trim()) throw new Error(r.stderr.trim().split('\n').pop());
  return r.stdout;
};
const acts = id => `<a href="plugin://youtube/play?id=${id}">[Play]</a> <a href="plugin://youtube/play?id=${id}&amp;audio=1">[Audio only]</a>`;
const search = async q => {
  const out = await ytdlp(['--flat-playlist', '--dump-json', '--', `ytsearch15:${q}`]);
  if (out === null) return missing('yt-dlp');
  const thumbs = plugin.store.get('thumbnails', true);
  const rows = out.split('\n').filter(l => l.startsWith('{')).map(l => JSON.parse(l)).filter(v => ID.test(v.id)).map(v =>
    `<tr>${thumbs ? `<td><a href="plugin://youtube/watch?v=${v.id}"><img src="https://i.ytimg.com/vi/${v.id}/mqdefault.jpg" width="160" height="90" alt="" border="0"></a></td>` : ''}<td><a href="plugin://youtube/watch?v=${v.id}"><b>${html(v.title ?? v.id)}</b></a><br>${html(v.channel ?? v.uploader ?? '')} - ${clock(v.duration)}<br>${acts(v.id)}</td></tr>`);
  return page(`${q} - YouTube`, form(q) + (rows.length ? `<table cellpadding="6">${rows.join('')}</table>` : '<p>No results.</p>'));
};
const info = async id => {
  if (cache.has(id)) return cache.get(id);
  const out = await ytdlp(['--skip-download', '--dump-single-json', '--', `https://www.youtube.com/watch?v=${id}`]);
  if (out === null) return null;
  const v = JSON.parse(out);
  if (!v?.id) throw new Error('YouTube gave no details for this video. It may be private or removed, or yt-dlp may need updating.');
  cache.set(id, v); if (cache.size > 30) cache.delete(cache.keys().next().value);
  return v;
};
const linkify = s => html(s).replace(/https?:\/\/[^\s<]+/g, u => `<a href="${u}">${u}</a>`).replace(/\n/g, '<br>');
const watch = async id => {
  const v = await info(id);
  if (!v) return missing('yt-dlp');
  const caps = v.subtitles && Object.keys(v.subtitles).length || v.automatic_captions && Object.keys(v.automatic_captions).length;
  const ch = (v.chapters ?? []).map(c => `<li>${(c.start_time >= 0.5 ? clock(c.start_time) : "0:00")} <a href="plugin://youtube/play?id=${id}&amp;t=${Math.floor(c.start_time)}">${html(c.title)}</a></li>`).join('');
  return page(v.title, `<h1>${html(v.title)}</h1><p>${html(v.channel ?? '')} - ${clock(v.duration)}${v.upload_date ? ' - ' + v.upload_date.replace(/(\d{4})(\d\d)(\d\d)/, '$1-$2-$3') : ''}</p>
<p>${acts(id)}${caps ? ` <a href="plugin://youtube/transcript?v=${id}">[Read transcript]</a>` : ''}</p>${ch ? `<h2>Chapters</h2><ul>${ch}</ul>` : ''}<hr><p>${linkify(v.description ?? '')}</p><hr>${form()}`);
};
const transcript = async id => {
  const v = await info(id);
  if (!v) return missing('yt-dlp');
  const pick = o => { const k = o && (['en', 'en-orig', 'en-US', 'en-GB', v.language].find(l => o[l]) ?? Object.keys(o)[0]); return k && o[k].find(f => f.ext === 'json3'); };
  const track = pick(v.subtitles) ?? pick(v.automatic_captions);
  if (!track) return page(v.title, `<h1>${html(v.title)}</h1><p>This video has no transcript.</p>`);
  const r = await links.fetch(track.url);
  if (r.status >= 400) throw new Error(`YouTube refused the transcript (${r.status}). Try again later.`);
  let out = '', para = '', from = 0, last = 0;
  for (const e of r.json().events ?? []) {
    const t = (e.segs ?? []).map(s => s.utf8).join('').replace(/\s+/g, ' ');
    if (!t.trim()) continue;
    if (!para) from = e.tStartMs / 1000;
    para += (para && !para.endsWith(' ') && !t.startsWith(' ') ? ' ' : '') + t; last = e.tStartMs / 1000;
    if (para.length > 500 || (para.length > 300 && /[.?!]\s*$/.test(para))) { out += `<p><small><a href="plugin://youtube/play?id=${id}&amp;t=${Math.floor(from)}">${clock(from || 0.6)}</a></small> ${html(para.trim())}</p>`; para = ''; }
  }
  if (para) out += `<p>${html(para.trim())}</p>`;
  return page(`${v.title} - transcript`, `<h1>${html(v.title)}</h1><p>${acts(id)}</p>${out}`);
};
const play = (id, req) => {
  if (!ID.test(id)) return page('YouTube', `${form()}<p>That isn't a video.</p>`);
  const mpv = MPV(), dl = YTDLP();
  if (!mpv) return missing('mpv');
  if (!dl) return missing('yt-dlp');
  const h = +plugin.store.get('height', 720), argv = [mpv, '--force-window=immediate', `--script-opts=ytdl_hook-ytdl_path=${dl}`];
  if (req.query('audio')) argv.push('--vid=no', '--ytdl-format=ba/b'); else argv.push(`--ytdl-format=bv*[height<=${h}]+ba/b[height<=${h}]/b`);
  if (/^\d+$/.test(req.query('t'))) argv.push(`--start=${req.query('t')}`);
  if (!links.spawn([...argv, '--', `https://www.youtube.com/watch?v=${id}`])) throw new Error('Could not start mpv');
  return page('Playing', `<h2>Opening in mpv...</h2><p>This can take a few seconds. Press Backspace to go back.</p>`);
};
const plugin = links.plugin({
  name: 'youtube', title: 'YouTube', version: '1.0', description: 'Search YouTube, read descriptions and transcripts, and play videos in mpv.',
  commands: [{ key: 'F4', title: 'YouTube', run: c => c.open('plugin://youtube/') }],
  url(url) {
    if (!/^https?:\/\/([a-z]+\.)?(youtube(-nocookie)?\.com|youtu\.be)(\/|$)/i.test(url)) return;
    const id = idOf(url);
    if (id) return `plugin://youtube/watch?v=${id}`;
    const q = new URL(url).searchParams.get('search_query');
    if (q) return `plugin://youtube/?q=${encodeURIComponent(q)}`;
    if (new URL(url).pathname === '/') return 'plugin://youtube/';
  },
  handle(req) {
    const v = req.query('v');
    switch (req.path) {
      case '/': { const q = req.query('q').trim(); if (!q) return page('YouTube', `<h1>YouTube</h1>${form()}<p>Search, or paste a video link.</p>`);
        let id; try { id = /^https?:/.test(q) ? idOf(q) : null; } catch {} return id ? { redirect: `plugin://youtube/watch?v=${id}` } : search(q); }
      case '/watch': return ID.test(v) ? watch(v) : undefined;
      case '/transcript': return ID.test(v) ? transcript(v) : undefined;
      case '/play': return play(req.query('id'), req);
    }
  },
});
