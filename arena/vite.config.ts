import { defineConfig } from 'vite';
import solid from 'vite-plugin-solid';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const version = readFileSync(new URL('./VERSION', import.meta.url), 'utf8').trim();
const revision = spawnSync('git', ['rev-parse', '--verify', 'HEAD'], {cwd:new URL('.', import.meta.url), encoding:'utf8'});
const modVersion = revision.status === 0 ? `${version} (build ${revision.stdout.trim().slice(0,8)})` : version;

export default defineConfig(({mode})=>({ root: 'companion/web', plugins: [solid()], worker: { format: 'es' },
  define: {'import.meta.env.VITE_COMMANDER_VERSION': JSON.stringify(modVersion)},
  build: { outDir: mode==='development'?'../../dist/development/companion':'../../dist/companion', emptyOutDir: true, license:{fileName:'THIRD-PARTY-NOTICES.md'}, chunkSizeWarningLimit: 1600 } }));
