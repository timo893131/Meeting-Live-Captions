"""Converts Fun-ASR-Nano-2512 (FunAudioLLM, Apache-2.0) for the browser: public/second-asr.js, scripts/prepare-review.mjs.

  python scripts/export-review.py fun.safetensors tokenizer_folder out_folder

fun.safetensors: official FunAudioLLM/Fun-ASR-Nano-2512-hf (revision in docs/handoff.md). tokenizer_folder: its Qwen3
config.json, vocab.json, merges.txt and tokenizer files. Needs torch, transformers, onnx, onnxruntime, onnxruntime-genai.
encoder.onnx is not made here: it is the int8 encoder + adaptor of sherpa-onnx's published export of the same model.
The language model becomes body.onnx (growing key/value cache, last hidden states out) and head.onnx (output layer + argmax,
run only for the positions that are needed; its int8 weights also serve as the word embeddings).
"""
import json, shutil, subprocess, sys, tempfile
from pathlib import Path

import numpy as np
import onnx
from onnx import TensorProto as T, helper as H, numpy_helper as N
from onnxruntime.quantization import QuantType, quantize_dynamic
from safetensors.torch import load_file, save_file

source, tokenizer, out = map(Path, sys.argv[1:4])
out.mkdir(parents=True, exist_ok=True)
int8 = dict(weight_type=QuantType.QInt8, op_types_to_quantize=['MatMul'], per_channel=True, extra_options={'MatMulConstBOnly': True})
PREFIX = 'model.language_model.'
with tempfile.TemporaryDirectory(dir=out) as folder:
    work = Path(folder)
    shutil.copytree(tokenizer, work / 'llm')
    weights = {'model.' + k[len(PREFIX):].removeprefix('model.'): v.contiguous().clone() for k, v in load_file(source).items() if k.startswith(PREFIX)}
    save_file(weights, work / 'llm/model.safetensors', metadata={'format': 'pt'})
    subprocess.run([sys.executable, '-m', 'onnxruntime_genai.models.builder', '-i', work / 'llm', '-o', work / 'body', '-p', 'fp32', '-e', 'cpu',
                    '--extra_options', 'exclude_embeds=true', 'exclude_lm_head=true'], check=True)
    quantize_dynamic(work / 'body/model.onnx', out / 'body.onnx', **int8)
    words = weights['model.embed_tokens.weight'].float().numpy()
    graph = H.make_graph([H.make_node('MatMul', ['h', 'W'], ['l']), H.make_node('ArgMax', ['l'], ['ids'], axis=-1, keepdims=0)], 'g',
                         [H.make_tensor_value_info('h', T.FLOAT, ['n', words.shape[1]])], [H.make_tensor_value_info('ids', T.INT64, ['n'])],
                         [N.from_array(np.ascontiguousarray(words.T), 'W')])
    onnx.save(H.make_model(graph, opset_imports=[H.make_opsetid('', 21)], ir_version=10), work / 'head.onnx')
    quantize_dynamic(work / 'head.onnx', out / 'head.onnx', **int8)
shutil.copy(tokenizer / 'vocab.json', out / 'vocab.json')
merges = [line for line in (tokenizer / 'merges.txt').read_text(encoding='utf8').split('\n') if line and not line.startswith('#version')]
(out / 'merges.json').write_text(json.dumps(merges, ensure_ascii=False), encoding='utf8')
# Places of the weights and scales inside head.onnx, for TABLE in scripts/prepare-review.mjs.
data = (out / 'head.onnx').read_bytes()
tensors = {i.name: N.to_array(i) for i in onnx.load_from_string(data).graph.initializer}
for name in ('W_quantized', 'W_scale'):
    raw = tensors[name].tobytes()
    print(name, {'offset': data.find(raw), 'bytes': len(raw)})
