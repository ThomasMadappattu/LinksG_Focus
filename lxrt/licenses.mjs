// Lists the npm packages that end up in the build, with their licences: node licenses.mjs
import { build } from 'esbuild';
import { readFileSync, readdirSync } from 'node:fs';
const here = p => new URL(p, import.meta.url).pathname;
const seen = new Set;
for (const f of ['page.js', 'plug.js', 'notes-lib.js']) {
  const r = await build({ entryPoints: [here(f)], bundle: true, write: false, metafile: true, format: 'iife', target: 'es2022',
    alias: { 'cssomnom/parse': here('./cssstub.js'), 'elkjs/lib/elk.bundled.js': here('./elkstub.js'), elkjs: here('./elkstub.js') } });
  for (const o of Object.values(r.metafile.outputs)) for (const [k, v] of Object.entries(o.inputs)) { const m = /node_modules\/((?:@[^/]+\/)?[^/]+)\//.exec(k); if (m && v.bytesInOutput) seen.add(m[1]); }
}
for (const n of [...seen].sort()) {
  const d = here(`./node_modules/${n}/`), p = JSON.parse(readFileSync(d + 'package.json'));
  const f = readdirSync(d).find(x => /^(licen[cs]e|copying)/i.test(x));
  console.log(`${'='.repeat(72)}\n${n} ${p.version} (${p.license})\n${'='.repeat(72)}\n${f ? readFileSync(d + f, 'utf8').trim() : 'NO LICENCE FILE'}\n`);
}
