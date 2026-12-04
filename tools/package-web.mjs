import { cp, mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { relative, resolve, sep } from 'node:path';

const dist = fileURLToPath(new URL('../web/dist/', import.meta.url));
const built = resolve(dist, 'surtironda');
const target = resolve(dist, 'lambda');
if (relative(dist, target) !== 'lambda') throw new Error('Unexpected build directory');
await rm(target, { recursive: true, force: true });
await mkdir(target, { recursive: true });
await cp(resolve(built, 'server'), resolve(target, 'server'), { recursive: true });
const assets = [];
for (const entry of await readdir(resolve(built, 'browser'), { recursive: true, withFileTypes: true })) {
  if (!entry.isFile() || !/\.(js|css|ico|svg|png|webp|woff2|txt)$/i.test(entry.name)) continue;
  const source = resolve(entry.parentPath, entry.name);
  const path = relative(resolve(built, 'browser'), source);
  await cp(source, resolve(target, 'browser', path));
  assets.push('/' + path.split(sep).join('/'));
}
await writeFile(resolve(target, 'public-assets.json'), JSON.stringify(assets.sort()));
await cp(new URL('../services/web/index.mjs', import.meta.url), resolve(target, 'index.mjs'));
console.log('Lambda SSR empaquetada en web/dist/lambda');
