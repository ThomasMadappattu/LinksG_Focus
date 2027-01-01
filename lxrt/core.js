// Built into Links: the start page, the plugin manager and the help page.
const { html } = links;
const KEYS = [
  ['g', 'Go to an address'], ['z or Backspace', 'Back'], ['x', 'Forward'], ['/ and n', 'Find, find next'], ['Space, b', 'Page down, page up'],
  ['F2', 'Start page'], ['F3', 'Plugins'], ['F4', 'YouTube'], ['F5', 'Books'], ['F6', 'Wider or narrower text'],
  ['F7', 'Focus: article only, or full page'], ['F8', 'Scripts on or off for this site'], ['F11', 'Hide or show the title and status bars'], ['F12', 'Notes'],
  ['In a note', 'e edit, m mind map, i ask the AI model'], ['On a web page', 'w save the page to Notes'], ['In a book', '] next chapter, [ previous chapter, t contents'],
  ['Esc or F9', 'Menu'], ['q', 'Quit'],
];
const start = () => links.page('Start', `<center><br><h1>Links Focus</h1>
<p><a href="plugin://notes/">Notes</a> &nbsp; <a href="plugin://epub/">Books</a> &nbsp; <a href="plugin://youtube/">YouTube</a> &nbsp; <a href="plugin://links/plugins">Plugins</a> &nbsp; <a href="plugin://links/help">Help</a></p>
<form action="https://lite.duckduckgo.com/lite/" method="get"><input type="text" name="q" size="45"> <input type="submit" value="Search the web"></form>
<form action="plugin://youtube/" method="get"><input type="text" name="q" size="45"> <input type="submit" value="Search YouTube"></form>
</center>`);
const help = () => links.page('Help', `<h1>Keys</h1><table cellpadding="4">${KEYS.map(([k, v]) => `<tr><td><b>${html(k)}</b></td><td>${html(v)}</td></tr>`).join('')}</table>
<p>Everything else works as in ordinary Links. Press Esc for the menus.</p><p><a href="plugin://links/">Start page</a></p>`);
const manager = () => {
  const rows = [...host.plugins.values()].filter(p => !p.core).map(p => {
    const on = host.enabled(p);
    return `<tr><td><b>${html(p.title ?? p.name)}</b> ${html(p.version ?? '')}<br>${html(p.description ?? '')}<br><small>${html(p.core ? 'Built in' : links.showPath(p.file))}</small></td>
<td><a href="plugin://links/${on ? 'off' : 'on'}?name=${html(p.name)}">[Turn ${on ? 'off' : 'on'}]</a>${on && p.handle ? ` <a href="plugin://${html(p.name)}/">[Open]</a>` : ''}</td></tr>`;
  });
  const errs = host.problems.map(e => `<li><b>${html(e.who)}</b><pre>${html(e.text)}</pre></li>`).join('');
  const blocked = host.settings.get('noscript', []);
  return links.page('Plugins', `<h1>Plugins</h1><table cellpadding="6">${rows.join('')}</table>
<p>To add a plugin, put its <code>.js</code> file in<br><code>${html(links.showPath(host.N.pluginDir))}</code><br>and restart Links. Plugins can read your files and start programs, so only install ones you trust.</p>
<h2>Sites with scripts turned off</h2>${blocked.length ? '<ul>' + blocked.map(h => `<li>${html(h)} <a href="plugin://links/allow?host=${encodeURIComponent(h)}">[Turn on]</a></li>`).join('') + '</ul>' : '<p>None. Press F8 on a page to turn its scripts off.</p>'}
<h2>Messages</h2>${errs ? `<ul>${errs}</ul>` : '<p>No problems reported.</p>'}<p><a href="plugin://links/">Start page</a></p>`);
};
const setOff = (name, off) => { const l = new Set(host.settings.get('disabled', [])); off ? l.add(name) : l.delete(name); host.settings.set('disabled', [...l]); return { redirect: 'plugin://links/plugins' }; };
links.plugin({
  name: 'links', title: 'Links', description: 'Start page and plugin manager',
  handle(req) {
    switch (req.path) {
      case '/': return start();
      case '/help': return help();
      case '/plugins': return manager();
      case '/on': return setOff(req.query('name'), false);
      case '/off': return setOff(req.query('name'), true);
      case '/allow': host.settings.set('noscript', host.settings.get('noscript', []).filter(h => h !== req.query('host'))); return { redirect: 'plugin://links/plugins' };
    }
  },
  commands: [
    { key: 'F2', title: 'Start page', run: c => c.open('plugin://links/') },
    { key: 'F3', title: 'Plugins', run: c => c.open('plugin://links/plugins') },
    { key: 'F6', title: 'Text width', run: c => { const steps = [640, 800, 1000, 0], w = steps[(steps.indexOf(host.settings.get('width', 800)) + 1) % 4]; host.settings.set('width', w); host.N.width(w); } },
    { key: 'F8', title: 'Scripts on or off here', run(c) {
      let h; try { h = new URL(c.url).hostname; } catch { return; }
      if (!h || c.url.startsWith('plugin:')) return;
      const l = new Set(host.settings.get('noscript', [])), off = !l.has(h);
      off ? l.add(h) : l.delete(h); host.settings.set('noscript', [...l]); host.N.reload();
    } },
    { key: 'F11', title: 'Hide or show bars', run() { const b = !host.settings.get('bars', true); host.settings.set('bars', b); host.N.bars(b); } },
  ],
  script(url, { page }) { return !host.settings.get('noscript', []).includes(new URL(page).hostname); },
});
host.N.width(host.settings.get('width', 800)); host.N.bars(host.settings.get('bars', true));
