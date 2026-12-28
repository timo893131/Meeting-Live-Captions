#!/usr/bin/env python3
"""Compare open-source ASR engines (sherpa-onnx, CPU) on a development set (NN.mp3 + NN.txt).

Streaming engines get the audio in 100 ms steps, as a live microphone would send it; offline engines get the same
pause-cut chunks (at most 9 s) that public/speech-chunker.js produces on the website. Scoring and church-term
correction are those of evaluate_meet.py. Prints totals only. DEVELOPMENT data only: never point this at MEET.

  python scripts/asr_bench.py --data data/bible-dev-v1 --engine xasr-480 --models models --output artifacts/bench
"""
import argparse
import json
import subprocess
import sys
import time
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT/'scripts'))
import evaluate_meet as ev  # noqa: E402

RATE = 16000
CHUNK_JS = """
import {createSegmenter} from '%s';
import {readFileSync, writeFileSync} from 'node:fs';
const raw = readFileSync(process.argv[2]), pcm = new Float32Array(raw.buffer, raw.byteOffset, raw.byteLength / 4);
const s = createSegmenter(), sizes = [], parts = [];
const take = list => { for (const c of list) { sizes.push(c.length); parts.push(Buffer.from(c.buffer, c.byteOffset, c.byteLength)); } };
for (let i = 0; i < pcm.length; i += 1600) take(s.push(pcm.slice(i, i + 1600)));
take(s.flush());
writeFileSync(process.argv[3], Buffer.concat(parts)); console.log(JSON.stringify(sizes));
"""


def site_chunks(pcm, work):
    script = work/'chunk.mjs'
    script.write_text(CHUNK_JS % (ROOT/'public/speech-chunker.js').as_uri())
    pcm.tofile(work/'in.f32')
    sizes = json.loads(subprocess.run(['node', script, work/'in.f32', work/'out.f32'], capture_output=True, text=True, check=True).stdout)
    data = np.fromfile(work/'out.f32', np.float32)
    return np.split(data, np.cumsum(sizes)[:-1])


def one(folder, pattern):
    found = sorted(Path(folder).glob(pattern))
    if not found:
        raise SystemExit(f'{folder}: no {pattern}')
    return str(found[0])


def build(engine, models, threads, hotwords, score):
    """-> ('online'|'offline', recognizer)"""
    import sherpa_onnx as so
    search = dict(decoding_method='modified_beam_search', hotwords_file=hotwords, hotwords_score=score, modeling_unit='bpe', bpe_vocab=str(models/'xasr-off/bpe.vocab')) if hotwords else {}
    if engine.startswith('xasr-') and engine != 'xasr-off':
        ms = engine.split('-')[1]
        d = models/f'xasr/deployment/models/chunk-{ms}ms-model'
        enc = str(d/f'encoder-{ms}ms.int8.onnx') if engine.endswith('int8') else str(d/f'encoder-{ms}ms.onnx')
        return 'online', so.OnlineRecognizer.from_transducer(
            tokens=str(d/'tokens.txt'), encoder=enc, decoder=str(d/f'decoder-{ms}ms.onnx'), joiner=str(d/f'joiner-{ms}ms.onnx'),
            num_threads=threads, enable_endpoint_detection=True, rule1_min_trailing_silence=2.0,
            rule2_min_trailing_silence=0.8, rule3_min_utterance_length=15, **search)
    if engine == 'zip-xl':
        d = models/'zip-xl'
        return 'online', so.OnlineRecognizer.from_transducer(
            tokens=str(d/'tokens.txt'), encoder=str(d/'encoder.int8.onnx'), decoder=str(d/'decoder.onnx'),
            joiner=str(d/'joiner.int8.onnx'), num_threads=threads, enable_endpoint_detection=True,
            rule2_min_trailing_silence=0.8, rule3_min_utterance_length=15, **search)
    if engine == 'whisper':  # the website today: large-v3-turbo with the same settings as cloudflare/worker.js
        from faster_whisper import WhisperModel
        return 'whisper', WhisperModel(str(models/'whisper-turbo'), device='cpu', compute_type='int8', cpu_threads=threads)
    d = models/engine
    if engine == 'xasr-off':
        return 'offline', so.OfflineRecognizer.from_transducer(
            encoder=one(d, 'encoder*'), decoder=one(d, 'decoder*'), joiner=one(d, 'joiner*'), tokens=str(d/'tokens.txt'), num_threads=threads, **search)
    if engine == 'sense':
        return 'offline', so.OfflineRecognizer.from_sense_voice(model=one(d, 'model*'), tokens=str(d/'tokens.txt'), num_threads=threads, language='zh', use_itn=False)
    if engine == 'firered2ctc':
        return 'offline', so.OfflineRecognizer.from_fire_red_asr_ctc(model=one(d, 'model*'), tokens=str(d/'tokens.txt'), num_threads=threads)
    if engine == 'qwen3':
        return 'offline', so.OfflineRecognizer.from_qwen3_asr(conv_frontend=one(d, 'conv*'), encoder=one(d, 'encoder*'), decoder=one(d, 'decoder*'), tokenizer=str(d/'tokenizer'), num_threads=threads)
    if engine == 'funasr':
        return 'offline', so.OfflineRecognizer.from_funasr_nano(encoder_adaptor=one(d, 'encoder*'), llm=one(d, 'llm*'), embedding=one(d, 'embedding*'), tokenizer=str(d/'Qwen3-0.6B'), num_threads=threads, itn=False)
    raise SystemExit(f'unknown engine {engine}')


def stream(rec, pcm):
    """Segments, and for each segment the delay between the end of its audio and the final text (audio time)."""
    s, out = rec.create_stream(), []
    pcm = np.concatenate([pcm, np.zeros(RATE*3, np.float32)])
    for i in range(0, len(pcm), 1600):
        s.accept_waveform(RATE, pcm[i:i+1600])
        while rec.is_ready(s):
            rec.decode_stream(s)
        if rec.is_endpoint(s):
            text = rec.get_result(s).strip()
            if text:
                out.append(text)
            rec.reset(s)
    text = rec.get_result(s).strip()
    return out + ([text] if text else [])


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument('--data', type=Path, required=True)
    p.add_argument('--engine', required=True)
    p.add_argument('--models', type=Path, default=Path('models'))
    p.add_argument('--output', type=Path, default=Path('artifacts/bench'))
    p.add_argument('--threads', type=int, default=2)
    p.add_argument('--only')
    p.add_argument('--hotwords', default='')
    p.add_argument('--hotwords-score', type=float, default=1.5)
    p.add_argument('--label')
    a = p.parse_args()
    if 'meet' in str(a.data.resolve()).lower().split('/')[-1]:
        raise SystemExit('MEET is sealed: development data only.')
    from opencc import OpenCC
    converter = OpenCC('s2tw')
    kind, rec = build(a.engine, a.models, a.threads, a.hotwords, a.hotwords_score)
    label = a.label or a.engine
    out = a.output/a.data.name/label; out.mkdir(parents=True, exist_ok=True)
    church, names = ev.church_terms(), ev.bible_names()
    total, audio_s, cpu_s = {}, 0, 0
    for mp3 in sorted(a.data.glob('*.mp3')):
        if a.only and mp3.stem not in a.only.split(','):
            continue
        pcm = ev.decode_audio(mp3); start = time.perf_counter()
        if kind == 'online':
            segments = stream(rec, pcm); used = time.perf_counter() - start
        else:
            chunks, segments, start = site_chunks(pcm, out), [], time.perf_counter()
            for c in chunks:
                if kind == 'whisper':
                    found, _ = rec.transcribe(c, language='zh', beam_size=5, condition_on_previous_text=False, vad_filter=False)
                    segments.append(''.join(x.text for x in found if not (x.no_speech_prob > 0.8 or (x.no_speech_prob > 0.6 and x.avg_logprob < -1))))
                    continue
                s = rec.create_stream(); s.accept_waveform(RATE, c); rec.decode_stream(s); segments.append(s.result.text.strip())
            used = time.perf_counter() - start
        audio_s += len(pcm)/RATE; cpu_s += used
        (out/f'{mp3.stem}.json').write_text(json.dumps(segments, ensure_ascii=False, indent=0), encoding='utf-8')
        reference = ev.normalize(ev.clean_reference(mp3.with_suffix('.txt').read_text(encoding='utf-8')), converter)
        spans = ev.category_spans(reference, church, names)
        trad = [converter.convert(s) for s in segments]
        for variant, texts in (('raw', trad), ('corrected', ev.corrections(trad)['phonetic'])):
            m, _ = ev.score(reference, ev.normalize(''.join(texts), converter), spans)
            t = total.setdefault(variant, {})
            for k, v in m.items():
                if isinstance(v, int):
                    t[k] = t.get(k, 0) + v
    for v, t in total.items():
        t['cer'] = round(t['edit_distance']/t['reference_chars'], 4)
        print(f"{label:22} {v:9} CER {t['cer']:.2%} (S{t['substitutions']} D{t['deletions']} I{t['insertions']})  "
              f"terms {t['terms_correct']}/{t['term_occurrences']}  names {t['names_correct']}/{t['name_occurrences']}  "
              f"bag {t['terms_bag_found']}+{t['terms_bag_extra']} {t['names_bag_found']}+{t['names_bag_extra']}  RTF {cpu_s/audio_s:.3f}", flush=True)
    (out/'summary.json').write_text(json.dumps(dict(engine=a.engine, label=label, threads=a.threads, hotwords=a.hotwords,
        hotwords_score=a.hotwords_score, audio_seconds=round(audio_s), rtf=round(cpu_s/audio_s, 4), totals=total), ensure_ascii=False, indent=1))


if __name__ == '__main__':
    main()
