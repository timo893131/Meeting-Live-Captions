// Prepares the in-browser speech recognizer: downloads the pinned X-ASR model, checks every SHA-256, splits the
// files below Cloudflare's per-asset size limit and adapts sherpa-onnx's WebAssembly build for a browser worker.
// Output: .asr-assets/manifest.json and .asr-assets/v/<version>/ (not in Git; served as /asr/).
import {createHash} from 'node:crypto';
import {mkdir, readFile, rm, stat, writeFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import path from 'node:path';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const OUT = path.join(ROOT, '.asr-assets'), CACHE = path.join(ROOT, 'models/asr-cache');
const PART_BYTES = 20 * 1024 * 1024;  // Workers static assets allow at most 25 MiB per file
// X-ASR-zh-en streaming, 960 ms chunks, int8 (upstream GilgameshWind/X-ASR-zh-en, Apache-2.0).
const SOURCE = 'https://huggingface.co/FreedomX77/X-ASR-960ms-INT8/resolve/2d28766fcedbb5ac4546e1c37564ee30b148ffe5/';
export const MODEL_FILES = {
  'encoder.onnx': '017e3cf23097302dbc57ebd72cf4a209cf55c367920669e2d9ce9c0381a96ddd',
  'decoder.onnx': 'a1cbc9eac2d5e3fb6617a218c67ad6daaa7f4e0fd225f08b2c22ab0413c8c257',
  'joiner.onnx': 'aedb7fa697b2ab43f20499826fff7c997eea7d67db77be97769aeeeb726e63b3',
  'tokens.txt': 'b818a60878b9aae978cbb8ad594acbd403d76d1af2e31ef4197c84e2dbdba27c',
  'bpe.model': 'f87a38025a5fdd1e4e9591f6a44bb81295097ce0b80df6f4ab9f44e52c64ca5f'
};
const sha256 = data => createHash('sha256').update(data).digest('hex');

async function modelFile(name) {
  const cached = path.join(CACHE, name);
  try { const data = await readFile(cached); if (sha256(data) === MODEL_FILES[name]) return data; } catch {}
  for (let attempt = 1; ; attempt++) {
    try {
      const response = await fetch(SOURCE + name);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const data = Buffer.from(await response.arrayBuffer());
      if (sha256(data) !== MODEL_FILES[name]) throw new Error('SHA-256 mismatch');
      await mkdir(CACHE, {recursive: true}); await writeFile(cached, data);
      return data;
    } catch (error) {
      if (attempt === 5) throw new Error(`Speech model download failed (${name}): ${error.message}`);
      await new Promise(resolve => setTimeout(resolve, 3000 * attempt));
    }
  }
}

/** sentencepiece model → "piece<TAB>score" lines, which sherpa-onnx uses to split hotwords into tokens. */
export function bpeVocab(buffer) {
  const lines = [];
  let at = 0;
  const varint = () => { let value = 0, shift = 0, byte; do { byte = buffer[at++]; value += (byte & 127) * 2 ** shift; shift += 7; } while (byte & 128); return value; };
  const skip = type => { if (type === 0) varint(); else if (type === 1) at += 8; else if (type === 2) { const n = varint(); at += n; } else if (type === 5) at += 4; else throw new Error('Unexpected wire type ' + type); };
  while (at < buffer.length) {
    const tag = varint();
    if (tag !== 10) { skip(tag & 7); continue; }  // field 1: repeated SentencePiece {1: piece, 2: score}
    const length = varint(), end = at + length;
    let piece = '', score = 0;
    while (at < end) {
      const inner = varint();
      if (inner === 10) { const n = varint(); piece = buffer.toString('utf8', at, at + n); at += n; }
      else if (inner === 21) { score = buffer.readFloatLE(at); at += 4; } else skip(inner & 7);
    }
    lines.push(`${piece}\t${score}`);
  }
  return lines.join('\n') + '\n';
}

// The npm build reads files straight from Node's file system. In a browser worker it must keep Emscripten's
// in-memory file system instead, and needs a small replacement for Node's "path".
const PATH_SHIM = '(()=>{const norm=p=>{const abs=p[0]==="/",o=[];for(const x of p.split("/")){if(!x||x===".")continue;x===".."?o.pop():o.push(x)}return(abs?"/":"")+o.join("/")||(abs?"/":".")};'
  + 'const resolve=(...a)=>{let r="";for(const x of a)if(x)r=x[0]==="/"?x:r+"/"+x;return norm("/"+r)};'
  + 'const relative=(a,b)=>{const f=norm(a).split("/").filter(Boolean),t=norm(b).split("/").filter(Boolean);let i=0;while(i<f.length&&i<t.length&&f[i]===t[i])i++;return[...f.slice(i).map(()=>".."),...t.slice(i)].join("/")};'
  + 'return{isAbsolute:p=>p[0]==="/",normalize:norm,dirname:p=>{const i=p.lastIndexOf("/");return i<0?".":i===0?"/":p.slice(0,i)},basename:p=>p.slice(p.lastIndexOf("/")+1),join:(...a)=>norm(a.filter(Boolean).join("/")),posix:{resolve,relative}}})()';
export function browserEngine(source) {
  const edits = [
    ['var nodePath=require("path")', 'var nodePath=ENVIRONMENT_IS_NODE?require("path"):' + PATH_SHIM],
    ['if(!ENVIRONMENT_IS_NODE){throw new Error("NODERAWFS is currently only supported on Node.js environment.")}', ''],
    ['for(var _key in NODERAWFS){', 'if(ENVIRONMENT_IS_NODE)for(var _key in NODERAWFS){']
  ];
  for (const [from, to] of edits) {
    if (source.split(from).length !== 2) throw new Error('sherpa-onnx build changed; review scripts/prepare-asr.mjs: ' + from.slice(0, 60));
    source = source.replace(from, () => to);
  }
  return source;
}

export async function prepareAsr() {
  const from = name => path.join(ROOT, 'node_modules', name);
  const files = {
    'engine.js': Buffer.from('/* sherpa-onnx (Apache-2.0), adapted for browser workers by scripts/prepare-asr.mjs */\n'
      + browserEngine(await readFile(from('sherpa-onnx/sherpa-onnx-wasm-nodejs.js'), 'utf8'))),
    'sherpa-onnx-asr.js': await readFile(from('sherpa-onnx/sherpa-onnx-asr.js')),
    'sherpa-onnx-wasm-nodejs.wasm': await readFile(from('sherpa-onnx/sherpa-onnx-wasm-nodejs.wasm')),
    'cn2t.js': await readFile(from('opencc-js/dist/esm/cn2t.js')),
    't2cn.js': await readFile(from('opencc-js/dist/esm/t2cn.js'))
  };
  const model = {};
  for (const name of Object.keys(MODEL_FILES)) model[name] = await modelFile(name);
  model['bpe.vocab'] = Buffer.from(bpeVocab(model['bpe.model'])); delete model['bpe.model'];
  const hash = createHash('sha256');
  for (const [name, data] of Object.entries({...files, ...model})) hash.update(name + sha256(data));
  const version = 'xasr960-' + hash.digest('hex').slice(0, 12), folder = path.join(OUT, 'v', version);
  try {
    if (JSON.parse(await readFile(path.join(OUT, 'manifest.json'), 'utf8')).version === version) { await stat(folder); return OUT; }
  } catch {}
  await rm(OUT, {recursive: true, force: true}); await mkdir(folder, {recursive: true});
  for (const [name, data] of Object.entries(files)) await writeFile(path.join(folder, name), data);
  const manifest = {version, base: `/asr/v/${version}/`, model: []};
  for (const [name, data] of Object.entries(model)) {
    const parts = [];
    for (let at = 0; at < data.length; at += PART_BYTES) {
      const part = data.subarray(at, at + PART_BYTES), file = `${name}.${String(parts.length).padStart(2, '0')}.bin`;
      await writeFile(path.join(folder, file), part); parts.push({file, bytes: part.length, sha256: sha256(part)});
    }
    manifest.model.push({name, bytes: data.length, parts});
  }
  await writeFile(path.join(OUT, 'manifest.json'), JSON.stringify(manifest, null, 1));
  return OUT;
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) console.log('Speech model ready:', await prepareAsr());
