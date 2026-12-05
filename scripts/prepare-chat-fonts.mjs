import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';

const revision = 'f1d05ec149e0d38e969d29ce6c07c8186ef352e8';
const hashes = [
  '60ae9ef8af119b2d470079f4e35e19760a4665646aa09979dc536ec30d04ce3d',
  '7e34b6005fa3e821979c63fe9ae9d1261b5ff4de3b12d2c71c240a949c5d5ad5',
  'bc9e4ed6ad5171df6241462906ee2097bf1cfe4a57e2943f0fd84cf16397a846',
];
const directory = new URL('../src/client/src/client-libs/', import.meta.url);
await mkdir(directory, { recursive: true });
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
await Promise.all(hashes.map(async (expected, index) => {
  const name = `font${index}_cp1251.fnt`;
  const target = new URL(name, directory);
  const cached = await readFile(target).catch(() => null);
  if (cached && sha(cached) === expected) return;
  const response = await fetch(`https://raw.githubusercontent.com/FWGS/xash-extras/${revision}/${name}`, {
    signal: AbortSignal.timeout(30000),
  });
  if (!response.ok) throw Error(`Could not fetch ${name}: HTTP ${response.status}`);
  const data = Buffer.from(await response.arrayBuffer());
  if (sha(data) !== expected) throw Error(`Incorrect digest for ${name}`);
  await writeFile(target, data);
}));
