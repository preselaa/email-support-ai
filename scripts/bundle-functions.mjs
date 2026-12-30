// Packs each Supabase function into ONE file: dist/functions/<name>.js.
// Why: it lets the server code be put online without the Supabase command line (see DECISIONS.md, "Putting the server online").
// Run:  npm run build:functions      Check it is up to date:  node scripts/bundle-functions.mjs --check
import { build } from 'esbuild';
import { readFileSync, existsSync } from 'node:fs';
export const FUNCTIONS = ['process-inbox', 'take-action', 'store-admin', 'mail-oauth'];
const alias = { postgres: 'npm:postgres@3.4.5', imapflow: 'npm:imapflow@1.0.171', nodemailer: 'npm:nodemailer@6.9.16', 'postal-mime': 'npm:postal-mime@2.4.3' };
const banner = '// Built from supabase/functions in github.com/preselaa/email-support-ai. Do not edit: change the source and run "npm run build:functions".';
export async function bundle(fn, write) {
  const r = await build({ entryPoints: [`supabase/functions/${fn}/index.ts`], bundle: true, format: 'esm', platform: 'neutral', target: 'es2022', minify: true, legalComments: 'none',
    outfile: `dist/functions/${fn}.js`, alias, external: ['npm:*', 'node:*'], banner: { js: banner }, write, logLevel: 'silent' });
  return write ? readFileSync(`dist/functions/${fn}.js`, 'utf8') : r.outputFiles[0].text;
}
export async function stale() {
  const out = [];
  for (const fn of FUNCTIONS) { const f = `dist/functions/${fn}.js`; if (!existsSync(f) || readFileSync(f, 'utf8') !== (await bundle(fn, false))) out.push(fn); }
  return out;
}
if (import.meta.url === `file://${process.argv[1]}`) {
  if (process.argv.includes('--check')) { const s = await stale(); if (s.length) { console.error('Out of date: ' + s.join(', ') + '. Run: npm run build:functions'); process.exit(1); } console.log('dist/functions is up to date'); }
  else for (const fn of FUNCTIONS) console.log(fn, (await bundle(fn, true)).length, 'bytes');
}
