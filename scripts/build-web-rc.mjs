// Stage into a new directory every time. Never mix RC assets with an older build.
import { copyFile, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { appVersion } from '../web/model.mjs';

const source = name => new URL('../web/' + name, import.meta.url);
const out = await mkdtemp(join(tmpdir(), 'pomo-web-' + appVersion + '-'));
const seen = new Set();
async function copyModule(name) {
  if (seen.has(name)) return;
  if (!/^[\w-]+\.mjs$/.test(name)) throw Error('Unexpected module ' + name);
  seen.add(name);
  const code = await readFile(source(name), 'utf8');
  await writeFile(join(out, name), code);
  for (const match of code.matchAll(/from\s+['"]\.\/([\w-]+\.mjs)['"]/g)) await copyModule(match[1]);
}
await copyModule('app.mjs');
await mkdir(join(out, 'audio'));
for (const asset of ['index.html', 'styles.css', 'credits.css', 'data-center.css',
  'focus-scenes.css', 'scene-lake.svg', 'scene-night.svg', 'dusk.svg', 'pomo.svg',
  'icon-192.png', 'icon-512.png', 'LICENSE', 'audio/Soft Noise.wav']) {
  await copyFile(source(asset), join(out, asset));
}
// The same settings schema works in both editions. No sibling audio requests in this package.
await writeFile(join(out, 'qishi_presets.json'), JSON.stringify({localOnly:true, presets:[]}));
const credits = await readFile(source('credits.html'), 'utf8');
await writeFile(join(out,'credits.html'), credits.replace('<main>', '<main><p class="package-note">本包仅使用合成提示音和轻柔底噪。以下 MP3 与栖时场景为完整音库的来源记录，未随包提供。</p>'));
console.log(out);
