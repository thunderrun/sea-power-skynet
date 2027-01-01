import { build } from 'esbuild';
import { copyFileSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { createRequire } from 'node:module';

const app = resolve(process.argv[2]);
const require = createRequire(import.meta.url);
const options = { bundle: true, minify: true, platform: 'node', target: 'node24', metafile: true, legalComments: 'inline' };

// Keep all JS at the same depth: catalogs, UI assets and the QuickJS worker are
// resolved relative to import.meta.url, including when it names a shared chunk.
const host = await build({
  ...options,
  entryPoints: { server: 'workshop/server.mjs', worker: '@earendil-works/pi-codemode/worker' },
  outdir: join(app, 'companion/host'), format: 'esm', splitting: true,
  external: ['@primno/dpapi'],
  banner: { js: 'import {createRequire as __createRequire} from "node:module"; const require=__createRequire(import.meta.url);' },
});
writeFileSync(join(app, 'package.json'), '{"private":true,"type":"module"}\n');

function copyModuleFile(path) {
  const destination = join(app, 'node_modules', path);
  mkdirSync(dirname(destination), { recursive: true });
  copyFileSync(require.resolve(path), destination);
}
copyModuleFile('quickjs-wasi/quickjs.wasm');
copyModuleFile('@earendil-works/pi-images/pi-images.wasm');

// Keep the native addon's loader in its normal CommonJS package layout so it
// can locate the Windows prebuild even when staged on Linux.
const dpapi = await build({
  ...options, entryPoints: [require.resolve('@primno/dpapi')], format: 'cjs',
  outfile: join(app, 'node_modules/@primno/dpapi/dist/index.js'),
});
copyModuleFile('@primno/dpapi/package.json');
copyModuleFile('@primno/dpapi/prebuilds/win32-x64/@primno+dpapi.node');

// Attribute the packages actually used, including vendored license files.
// Packages without a license file are explicitly attributed in NOTICE.txt.
const coveredByNotice = new Set([
  '@aws-sdk/credential-provider-http', '@aws-sdk/credential-provider-login', '@aws-sdk/nested-clients',
  '@earendil-works/chord', '@earendil-works/pi-ai', '@earendil-works/pi-codemode', '@earendil-works/pi-durable',
  '@earendil-works/pi-schema', '@earendil-works/pi-telemetry', 'data-uri-to-buffer', 'proxy-agent-negotiate', 'standardwebhooks',
]);
const packages = new Set();
for (const input of [...Object.keys(host.metafile.inputs), ...Object.keys(dpapi.metafile.inputs)]) {
  const path = input.match(/^(.*\bnode_modules\/(?:@[^/]+\/)?[^/]+)\//);
  if (path) packages.add(path[1]);
}
const notices = [];
const lock = JSON.parse(readFileSync('package-lock.json', 'utf8')).packages;
for (const directory of [...packages].sort()) {
  const { name, version } = JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8'));
  if (lock[directory]?.version !== version) throw Error(`Unpinned host dependency: ${name}@${version}. Run npm ci.`);
  const files = readdirSync(directory, { recursive: true, withFileTypes: true }).filter(file =>
    file.isFile() && /(?:^|[._-])(?:licen[cs]es?|copying|copyright|notices?|third[._-]party)(?:$|[._-])/i.test(file.name)
    && !relative(directory, file.parentPath).split(sep).includes('node_modules')
  ).map(file => relative(directory, join(file.parentPath, file.name))).sort();
  notices.push(`${name}@${version}`, ...files.map(file => `${file}:\n${readFileSync(join(directory, file), 'utf8').trimEnd()}`));
  // A vendored notice (e.g. pi-schema's TypeBox license) covers that component,
  // not the package that includes it.
  if (!files.some(file => dirname(file) === '.')) {
    if (!coveredByNotice.has(name)) throw Error(`Missing host license for ${name}@${version}`);
    notices.push('See NOTICE.txt.');
  }
}
writeFileSync(join(app, 'HOST-LICENSES.txt'), notices.join('\n\n') + '\n');
