import { cpSync, mkdirSync, rmSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';

const root = process.cwd();
const out = resolve(root, 'www');

if (existsSync(out)) {
  rmSync(out, { recursive: true, force: true });
}
mkdirSync(out, { recursive: true });

const publicEntries = [
  'index.html',
  'manifest.webmanifest',
  'sw.js',
  'assets',
  'styles/tokens.css',
  'styles/base.css',
  'styles/layout.css',
  'styles/components.css',
  'src/main.js',
  'src/config',
  'src/services',
  'src/state',
  'src/components',
];

for (const entry of publicEntries) {
  const src = resolve(root, entry);
  const dest = resolve(out, entry);
  if (existsSync(src)) {
    mkdirSync(resolve(dest, '..'), { recursive: true });
    cpSync(src, dest, { recursive: true });
  }
}

console.log('[OYE] Synced public messenger build to ./www (admin console excluded).');

import { build } from 'esbuild';
await build({
  entryPoints: ['scripts/vendor.mjs'],
  bundle: true,
  platform: 'browser',
  format: 'esm',
  minify: true,
  outfile: 'www/src/vendor.js',
});

cpSync('supabase/functions/_shared/rules.js', 'www/src/services/rules.js');

if (process.argv.includes('--admin')) {
  for (const entry of ['admin.html', 'styles/admin.css', 'src/admin'])
    cpSync(entry, 'www/' + entry, { recursive: true });
}

await build({
  entryNames: '[name]',
  entryPoints: ['src/services/pgp.js', 'scripts/livekit.js'],
  outdir: 'www/src/services',
  bundle: true,
  platform: 'browser',
  format: 'esm',
  minify: true,
});
