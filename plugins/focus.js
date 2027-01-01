// Focus: shows the article alone when a page has one. Otherwise it tidies the page
// and moves menus, sidebars and footers below the main text. F7 switches it off and on.
const JUNK = /(^|[\s_-])(cookie|consent|gdpr|newsletter|subscribe|promo|popup|modal-backdrop|overlay|advert(isement)?|ads?|sponsor(ed)?|social-share|share-bar|sharing|related-posts|outbrain|taboola)([\s_-]|$)/i;
const plugin = links.plugin({
  name: 'focus', title: 'Focus', version: '1.0', description: 'Shows the article alone, and moves menus out of the way elsewhere.',
  commands: [{ key: 'F7', title: 'Focus on or off', run(c) { plugin.store.set('on', !plugin.store.get('on', true)); c.refresh(); } }],
  page(doc, { url, fresh }) {
    if (!plugin.store.get('on', true) || !/^https?:/.test(url) || !doc.body) return;
    const { pathname } = new URL(url);
    if (pathname !== '/' && links.isProbablyReaderable(doc, { visibilityChecker: e => !links.isHidden(e) })) {
      // Readability takes the document apart, so a page that turns out not to be an article is read again
      const title = doc.title, base = doc.querySelector('base[href]')?.getAttribute('href');
      const a = new links.Readability(doc, { keepClasses: false }).parse();
      const out = a?.length > 600 && links.parseHTML(a.content), body = out?.body;
      const linked = body ? [...body.querySelectorAll('a')].reduce((n, e) => n + e.textContent.length, 0) / (body.textContent.length || 1) : 1;
      if (linked < 0.4) {                                          // mostly links means a front page
        const by = [a.byline?.length < 100 ? a.byline : '', a.siteName, `${Math.max(1, Math.round(a.length / 1200))} min read`].filter(Boolean).map(links.html).join(' | ');
        out.head.innerHTML = `${base ? `<base href="${links.html(base)}">` : ''}<title>${links.html(a.title ?? title)}</title>`;
        body.insertAdjacentHTML('afterbegin', `<h1>${links.html(a.title ?? title)}</h1><p><small>${by}</small></p>`);
        body.insertAdjacentHTML('beforeend', '<hr><p><small>Press F7 for the full page.</small></p>');
        return out;
      }
      doc = fresh();
    }
    for (const e of [...doc.querySelectorAll('[id],[class]')]) {
      if (!JUNK.test(`${e.id} ${e.getAttribute('class') ?? ''}`) || /^(html|body|main|article|form|input)$/.test(e.localName)) continue;
      if (e.textContent.length < 1500 && !e.querySelector('main,article,h1')) e.remove();
    }
    const main = doc.querySelector('main,[role=main]');           // the main text goes first
    if (main && main.textContent.trim().length > 200 && !main.closest('form')) doc.body.prepend(main);
    const aside = [...doc.querySelectorAll('nav,[role=navigation],aside,footer,[role=contentinfo]')].filter(e => !e.parentNode?.closest?.('nav,[role=navigation],aside,footer,[role=contentinfo]') && !e.closest('article,main'));
    const rest = doc.body.textContent.length - aside.reduce((n, e) => n + e.textContent.length, 0);
    if (aside.length && rest > 200) { const hr = doc.createElement('hr'); doc.body.append(hr, ...aside); }
    return doc;
  },
});
