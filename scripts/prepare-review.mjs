// Prepares the recognizer that takes a second look at finished captions (public/second-asr.js): Fun-ASR-Nano-2512
// (FunAudioLLM, Apache-2.0) converted to int8 ONNX by scripts/export-review.py. Checks every SHA-256 and splits the
// files below Cloudflare's per-asset limit. Output: .review-assets/ (not in Git; served as /review/).
import {createHash} from 'node:crypto';
import {createReadStream, createWriteStream} from 'node:fs';
import {mkdir, open, readFile, rename, rm, stat, writeFile} from 'node:fs/promises';
import {Readable} from 'node:stream';
import {pipeline} from 'node:stream/promises';
import {fileURLToPath} from 'node:url';
import path from 'node:path';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const OUT = path.join(ROOT, '.review-assets'), CACHE = path.join(ROOT, 'models/review-cache');
const PART_BYTES = 20 * 1024 * 1024;
// Pinned download address of the converted files. Empty until they are published: the site then has no second look,
// unless the files are already in models/review-cache.
const SOURCE = process.env.REVIEW_MODEL_SOURCE || '';
export const REVIEW_FILES = {
  'body.onnx': '928e19bafae79f7109fdcb6ec9edcb7bc74728cd254a62813c49469399aecd77',
  'encoder.onnx': 'f36dea2e30fbc33b5db1d7a7265cc976c5e5586c77b042d5adb1ad27c72db422',
  'head.onnx': '4e29c22cd5e33e3bfe135b9cdd1d8e9951e3020c0248dd60e75d8f6f83ff79bc',
  'vocab.json': 'ca10d7e9fb3ed18575dd1e277a2579c16d108e32f27439684afa0e10b1440910',
  'merges.json': '3521b423bf729eabaca93736c1cb9f763a37bb98e5a700811f047976150b7d68'
};
// Where the output layer's int8 weights and scales stand inside head.onnx: they are also the word embeddings.
const TABLE = {weights: {offset: 760255, bytes: 155582464}, scales: {offset: 506, bytes: 607744}};
const RUNTIME = ['ort.wasm.min.mjs', 'ort-wasm-simd-threaded.mjs', 'ort-wasm-simd-threaded.wasm'];

async function hashFile(file) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}
/** Path of a checked model file, or null when it is neither here nor published. */
async function modelFile(name) {
  const cached = path.join(CACHE, name), present = await stat(cached).catch(() => null);
  if (present && await hashFile(cached) === REVIEW_FILES[name]) return cached;
  if (!SOURCE) return null;
  await mkdir(CACHE, {recursive: true});
  for (let attempt = 1; ; attempt++) {
    const partial = cached + '.partial';
    try {
      const response = await fetch(SOURCE + name);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      await pipeline(Readable.fromWeb(response.body), createWriteStream(partial));
      if (await hashFile(partial) !== REVIEW_FILES[name]) throw new Error('SHA-256 mismatch');
      await rename(partial, cached);
      return cached;
    } catch (error) {
      await rm(partial, {force: true});
      if (attempt === 5) throw new Error(`Review model download failed (${name}): ${error.message}`);
      await new Promise(resolve => setTimeout(resolve, 3000 * attempt));
    }
  }
}
/** Folder with the assets, or null when the model is not available. */
export async function prepareReview() {
  const runtime = {}, hash = createHash('sha256').update(JSON.stringify([REVIEW_FILES, TABLE]));
  for (const name of RUNTIME) { runtime[name] = await readFile(path.join(ROOT, 'node_modules/onnxruntime-web/dist', name)); hash.update(runtime[name]); }
  const version = 'funasr-nano-' + hash.digest('hex').slice(0, 12), folder = path.join(OUT, 'v', version);
  try {
    if (JSON.parse(await readFile(path.join(OUT, 'manifest.json'), 'utf8')).version === version) { await stat(folder); return OUT; }
  } catch {}
  const paths = {};
  for (const name of Object.keys(REVIEW_FILES)) if (!(paths[name] = await modelFile(name))) return null;
  await rm(OUT, {recursive: true, force: true}); await mkdir(folder, {recursive: true});
  for (const [name, data] of Object.entries(runtime)) await writeFile(path.join(folder, name), data);
  const manifest = {version, base: `/review/v/${version}/`, table: TABLE, files: []};
  for (const [name, source] of Object.entries(paths)) {
    const handle = await open(source), {size} = await handle.stat(), parts = [];
    for (let at = 0; at < size; at += PART_BYTES) {
      const part = Buffer.alloc(Math.min(PART_BYTES, size - at)); await handle.read(part, 0, part.length, at);
      const file = `${name}.${String(parts.length).padStart(2, '0')}.bin`;
      await writeFile(path.join(folder, file), part);
      parts.push({file, bytes: part.length, sha256: createHash('sha256').update(part).digest('hex')});
    }
    await handle.close(); manifest.files.push({name, bytes: size, parts});
  }
  await writeFile(path.join(OUT, 'manifest.json'), JSON.stringify(manifest, null, 1));
  return OUT;
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  console.log('Review model:', await prepareReview() || 'not available (no published source and no files in models/review-cache)');
}
