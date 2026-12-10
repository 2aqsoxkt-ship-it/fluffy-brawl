import { readFile, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { brotliCompress, constants } from 'node:zlib';

const compress = promisify(brotliCompress);
const dist = process.argv[2] ? resolve(process.argv[2]) : fileURLToPath(new URL('../dist/', import.meta.url));
const originals = ['rigged_white_cat.glb', 'rigged_yellow_dog.glb', 'rigged_office_cat.glb', 'rigged_street_girl.glb'];

await Promise.all(originals.map(async name => {
  const file = join(dist, 'assets', 'models', name);
  const raw = await readFile(file);
  const bytes = await compress(raw, { params: { [constants.BROTLI_PARAM_QUALITY]: 7 } });
  await writeFile(file + '.br', bytes);
}));
