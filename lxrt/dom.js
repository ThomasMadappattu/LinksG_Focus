// DOM shared by page scripts and plugins: linkedom plus the missing pieces,
// and a serializer that writes plain HTML for Links to lay out.
import * as linkedom from 'linkedom';
import { registerHTMLClass } from './node_modules/linkedom/esm/shared/register-html-class.js';

registerHTMLClass('form', linkedom.HTMLFormElement);      // linkedom leaves this one out

// linkedom keeps documents as written; browsers always supply <html>, <head> and <body>.
const HEADY = /^(title|meta|link|base|style|script|noscript)$/;
export const parseHTML = html => {
  const win = linkedom.parseHTML(/\S/.test(html) ? html : '<html></html>'), doc = win.document;
  const top = [...doc.childNodes].filter(n => n.nodeType !== 10);
  let root = top.find(n => n.localName === 'html');
  if (!root) { root = doc.createElement('html'); doc.append(root); }
  if (top.some(n => n !== root)) { const at = top.indexOf(root), before = [], after = []; top.forEach((n, i) => { if (n !== root) (at >= 0 && i < at ? before : after).push(n); }); root.prepend(...before); root.append(...after); }
  let kids = [...root.childNodes], head = kids.find(n => n.localName === 'head'), body = kids.find(n => n.localName === 'body' || n.localName === 'frameset');
  if (!head) {
    head = doc.createElement('head');
    const lead = [];
    if (!body) for (const n of kids) { if (n.nodeType === 1 ? !HEADY.test(n.localName) : n.nodeType === 3 && /\S/.test(n.data)) break; lead.push(n); }
    root.prepend(head); head.append(...lead);
  } else if (root.firstElementChild !== head) root.prepend(head);
  if (!body) { body = doc.createElement('body'); root.append(body); }
  kids = [...root.childNodes].filter(n => n !== head && n !== body);
  if (kids.length && body.localName === 'body') {
    const early = kids.filter(n => body.compareDocumentPosition(n) & 2);
    body.prepend(...early); body.append(...kids.filter(n => !early.includes(n)));
  }
  return win;
};
export const LXID = Symbol('lxid');

/* ---- events: capture, bubbling, once, signal, correct `this` ---- */
const listeners = new WeakMap();
export const clickable = new WeakSet();
let report = e => {};
export const onError = fn => { report = fn; };
const ET = linkedom.EventTarget.prototype;
const capt = o => typeof o === 'object' ? !!o?.capture : !!o;

ET.addEventListener = function (type, fn, opt) {
  if (!fn) return;
  const self = this ?? globalThis;
  let map = listeners.get(self);
  if (!map) listeners.set(self, map = new Map);
  let list = map.get(type);
  if (!list) map.set(type, list = []);
  const capture = capt(opt);
  if (list.some(l => l.fn === fn && l.capture === capture)) return;
  list.push({ fn, capture, once: !!opt?.once });
  if (/^(click|mousedown|mouseup|pointerdown|pointerup)$/.test(type)) clickable.add(self);
  opt?.signal?.addEventListener?.('abort', () => self.removeEventListener(type, fn, opt));
};
ET.removeEventListener = function (type, fn, opt) {
  const list = listeners.get(this)?.get(type), capture = capt(opt);
  const i = list ? list.findIndex(l => l.fn === fn && l.capture === capture) : -1;
  if (i >= 0) list.splice(i, 1);
};
export const hasListener = (t, type) => !!listeners.get(t)?.get(type)?.length;

ET.dispatchEvent = function (event) {
  const path = [];
  for (let n = this; n; n = n._getParent?.()) path.push(n);
  Object.defineProperties(event, {
    target: { value: this, configurable: true, writable: true },
    srcElement: { value: this, configurable: true, writable: true },
  });
  event._path = path.map(currentTarget => ({ currentTarget }));
  const fire = (node, phase, capture) => {
    const list = listeners.get(node)?.get(event.type);
    if (!list) return;
    event.currentTarget = node;
    event.eventPhase = phase;
    for (const l of [...list]) {
      if (capture !== null && l.capture !== capture) continue;
      if (l.once) node.removeEventListener(event.type, l.fn, l.capture);
      try {
        if (typeof l.fn === 'function') {
          if (l.fn.call(node === globalThis.document?._getParent?.() ? globalThis : node, event) === false && l.fn._inline)
            event.preventDefault();
        } else l.fn.handleEvent?.(event);
      } catch (e) { report(e); }
      if (event._stopImmediatePropagationFlag) return;
    }
  };
  for (let i = path.length - 1; i > 0 && !event.cancelBubble; i--) fire(path[i], 1, true);
  if (!event.cancelBubble) fire(this, 2, null);
  if (event.bubbles) for (let i = 1; i < path.length && !event.cancelBubble; i++) fire(path[i], 3, false);
  event.currentTarget = null;
  event.eventPhase = 0;
  return !event.defaultPrevented;
};
linkedom.Event.prototype.preventDefault = function () {
  if (this.cancelable) this.defaultPrevented = true;
};

/* ---- form controls ---- */
const def = (C, props) => Object.defineProperties(C.prototype, Object.getOwnPropertyDescriptors(props));
const bool = name => ({
  get() { return this.hasAttribute(name); },
  set(v) { v ? this.setAttribute(name, '') : this.removeAttribute(name); },
  configurable: true, enumerable: true,
});
const text = (name, dflt = '') => ({
  get() { return this.getAttribute(name) ?? dflt; },
  set(v) { this.setAttribute(name, String(v)); },
  configurable: true, enumerable: true,
});
const props = (C, map) => C && Object.defineProperties(C.prototype, map);
const owner = { get() { return this.closest('form'); }, configurable: true };
const { HTMLInputElement: In, HTMLSelectElement: Se, HTMLOptionElement: Op, HTMLTextAreaElement: Ta,
  HTMLButtonElement: Bu, HTMLFormElement: Fo, HTMLElement: El, HTMLDetailsElement: De } = linkedom;

props(In, {
  name: text('name'), placeholder: text('placeholder'), defaultValue: text('value'), form: owner,
  checked: bool('checked'), defaultChecked: bool('checked'), required: bool('required'),
  readOnly: bool('readonly'), multiple: bool('multiple'), files: { value: [], writable: true },
  type: {
    get() { return (this.getAttribute('type') || 'text').toLowerCase(); },
    set(v) { this.setAttribute('type', v); }, configurable: true, enumerable: true,
  },
  value: {
    get() { return this.getAttribute('value') ?? (/^(checkbox|radio)$/.test(this.type) ? 'on' : ''); },
    set(v) { this.setAttribute('value', v == null ? '' : String(v)); }, configurable: true, enumerable: true,
  },
});
props(Ta, { name: text('name'), placeholder: text('placeholder'), form: owner, required: bool('required'),
  type: { get() { return 'textarea'; }, configurable: true } });
props(Bu, { name: text('name'), value: text('value'), form: owner, disabled: bool('disabled'), type: text('type', 'submit') });
props(Op, {
  selected: bool('selected'), disabled: bool('disabled'), text: { get() { return this.textContent.trim(); }, configurable: true },
  value: {
    get() { return this.getAttribute('value') ?? this.textContent.trim(); },
    set(v) { this.setAttribute('value', String(v)); }, configurable: true, enumerable: true,
  },
});
props(Se, {
  name: text('name'), form: owner, multiple: bool('multiple'),
  type: { get() { return this.multiple ? 'select-multiple' : 'select-one'; }, configurable: true },
  length: { get() { return this.options.length; }, configurable: true },
  selectedOptions: { get() { return [...this.options].filter(o => o.selected); }, configurable: true },
  selectedIndex: {
    get() { const o = [...this.options], i = o.findIndex(x => x.selected); return i < 0 && o.length ? 0 : i; },
    set(n) { [...this.options].forEach((o, i) => { o.selected = i === +n; }); }, configurable: true,
  },
  value: {
    get() { return this.options[this.selectedIndex]?.value ?? ''; },
    set(v) { [...this.options].forEach(o => { o.selected = o.value === String(v); }); },
    configurable: true, enumerable: true,
  },
});
props(Fo, {
  action: text('action'), name: text('name'), target: text('target'), noValidate: bool('novalidate'),
  method: { get() { return (this.getAttribute('method') || 'get').toLowerCase(); }, set(v) { this.setAttribute('method', v); }, configurable: true },
  enctype: text('enctype', 'application/x-www-form-urlencoded'),
  elements: {
    get() {
      const list = [...this.querySelectorAll('input,select,textarea,button')];
      list.namedItem = n => list.find(e => e.name === n || e.id === n) ?? null;
      for (const e of list) for (const k of [e.name, e.id]) if (k && !(k in list)) list[k] = e;
      return list;
    }, configurable: true,
  },
  length: { get() { return this.elements.length; }, configurable: true },
});
props(De, { open: bool('open') });
props(El, {
  hidden: bool('hidden'), checkValidity: { value() { return true; } }, reportValidity: { value() { return true; } },
  setCustomValidity: { value() {} }, title: text('title'), lang: text('lang'), dir: text('dir'),
});

/* ---- layout queries: there is no CSS box model, so answer neutrally ---- */
const rect = () => ({ x: 0, y: 0, top: 0, left: 0, right: 800, bottom: 20, width: 800, height: 20, toJSON() { return this; } });
for (const k of ['offsetWidth', 'clientWidth', 'scrollWidth']) props(linkedom.Element ?? El, { [k]: { value: 800, configurable: true } });
for (const k of ['offsetHeight', 'clientHeight', 'scrollHeight']) props(linkedom.Element ?? El, { [k]: { value: 20, configurable: true } });
for (const k of ['offsetTop', 'offsetLeft', 'clientTop', 'clientLeft']) props(linkedom.Element ?? El, { [k]: { value: 0, configurable: true } });
def(El, {
  getBoundingClientRect: rect, getClientRects() { return [rect()]; }, scrollIntoView() {}, scrollTo() {}, scrollBy() {},
  focus() { if (this.ownerDocument) this.ownerDocument._active = this; }, blur() { if (this.ownerDocument) this.ownerDocument._active = null; },
  select() {}, setSelectionRange() {}, animate() { return { finished: Promise.resolve(), cancel() {}, play() {}, addEventListener() {} }; },
  attachInternals() { return {}; }, setPointerCapture() {}, releasePointerCapture() {}, checkVisibility() { return !isHidden(this); },
});
Object.defineProperty(El.prototype, 'scrollTop', { value: 0, writable: true, configurable: true });
Object.defineProperty(El.prototype, 'scrollLeft', { value: 0, writable: true, configurable: true });

/* ---- serializer ---- */
const VOID = new Set('area base br col embed hr img input link meta param source track wbr frame basefont bgsound'.split(' '));
const SKIP = new Set('script style template svg link object embed audio video canvas'.split(' '));
const KEEP = new Set(('href src alt title name value type action method enctype target colspan rowspan width height align valign ' +
  'checked selected disabled readonly multiple size maxlength rows cols wrap id color bgcolor text vlink alink face border content ' +
  'http-equiv charset usemap ismap shape coords start nowrap cellpadding cellspacing marginwidth marginheight scrolling ' +
  'frameborder noshade clear label compact accept placeholder background').split(' '));
const BLOCK = new Set('section article main header footer aside nav figure figcaption hgroup details summary dialog search'.split(' '));
const CONTROL = new Set('input select textarea button'.split(' '));
const escT = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
export const escapeHTML = s => escT(String(s ?? '')).replace(/"/g, '&quot;');

export function isHidden(el) {
  if (el.hasAttribute('hidden')) return true;
  const st = el.getAttribute('style');
  if (st && /(^|;)\s*(display\s*:\s*none|visibility\s*:\s*hidden)/i.test(st)) return true;
  return el.localName === 'dialog' && !el.hasAttribute('open');
}

// opts.number(el): returns an id for elements that scripts may act on, or 0.
// opts.full: keep the structure (classes, sections, roles) that plugins look at.
export function serialize(document, opts = {}) {
  const out = [], number = opts.number ?? (el => +el.getAttribute('lxid') || 0);
  const full = !!opts.full;
  const walk = (node, inLink, inHead) => {
    for (let c = node.firstChild; c; c = c.nextSibling) {
      if (c.nodeType === 3) { out.push(escT(c.data)); continue; }
      if (c.nodeType !== 1) continue;
      let tag = c.localName;
      if (SKIP.has(tag)) {
        if (tag === 'video' || tag === 'audio') media(c);
        continue;
      }
      if (tag === 'noscript' && opts.scripts) continue;
      if (tag === 'meta' && /content-type/i.test(c.getAttribute('http-equiv') || '')) continue;
      if (!inHead && isHidden(c)) continue;
      const id = inHead ? 0 : number(c);
      let wrap = false;
      if (tag === 'a') {
        if (id && !c.hasAttribute('href')) { out.push(`<a href="#" lxid="${id}">`); walk(c, true); out.push('</a>'); continue; }
      } else if (id && !CONTROL.has(tag)) wrap = !inLink && !c.querySelector('a,button,input,select,textarea');
      if (tag.includes('-')) tag = 'div';
      const real = !full && BLOCK.has(tag) ? 'div' : tag;
      out.push('<', real);
      for (const { name, value } of c.attributes) {
        if (!(KEEP.has(name) || (full && /^(class|role|rel|itemprop|itemtype|itemscope|property|datetime|aria-(modal|label|hidden)|srcset|data-src)$/.test(name))) || (name === 'charset' && tag === 'meta')) continue;
        out.push(' ', name, '="', escapeHTML(value), '"');
      }
      if (tag === 'img' && !c.getAttribute('src')) {
        const s = c.getAttribute('data-src') || (c.getAttribute('srcset') || c.getAttribute('data-srcset') || '').trim().split(/\s+/)[0];
        if (s) out.push(' src="', escapeHTML(s), '"');
      }
      if (id && (tag === 'a' || CONTROL.has(tag))) out.push(` lxid="${id}"`);
      out.push('>');
      if (VOID.has(tag)) continue;
      if (tag === 'button' && !full) {
        const t = c.textContent.replace(/\s+/g, ' ').trim() || c.getAttribute('title') || c.querySelector('img[alt]')?.getAttribute('alt') || '';
        out.push('[ ', escT(t), ' ]</button>'); continue;
      }
      if (wrap) out.push(`<a href="#" lxid="${id}">`);
      walk(c, inLink || tag === 'a' || wrap, inHead || tag === 'head');
      if (wrap) out.push('</a>');
      out.push('</', real, '>');
    }
  };
  const media = v => {
    const src = v.getAttribute('src') || v.querySelector('source')?.getAttribute('src');
    if (src && !src.startsWith('blob:')) out.push(`<a href="${escapeHTML(src)}">[${v.localName}]</a> `);
  };
  if (document.nodeType === 9) { out.push('<html>'); walk(document.documentElement, false, false); out.push('</html>'); } else walk(document, false, false);
  return out.join('');
}
