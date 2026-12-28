import test from 'node:test';
import assert from 'node:assert/strict';
import {hotwordList, isHandheld, tidyText} from '../public/local-asr.js';
import {bpeVocab, browserEngine} from '../scripts/prepare-asr.mjs';

test('recognizer output: spaces and leading punctuation are cleaned, English words keep theirs', () => {
  assert.equal(tidyText('， 我们 读 罗马书 ， 阿们 。'), '我们读罗马书，阿们。');
  assert.equal(tidyText(' the body of christ '), 'the body of christ');
  assert.equal(tidyText('。'), '');
});
test('hotwords are simplified, Chinese only, unique and limited in order', () => {
  const simplify = text => text.replaceAll('羅', '罗');
  assert.deepEqual(hotwordList(['羅馬', '罗馬', 'Lee', '神', '以弗所書'], simplify), ['罗馬', '以弗所書']);
  assert.equal(hotwordList(['一二', '三四', '五六'], simplify, 2).length, 2);
});
test('phones and tablets are recognized, computers are not', () => {
  assert.equal(isHandheld({userAgent: 'iPhone'}), true);
  assert.equal(isHandheld({userAgent: 'Macintosh', platform: 'MacIntel', maxTouchPoints: 5}), true);
  assert.equal(isHandheld({userAgent: 'Macintosh', platform: 'MacIntel', maxTouchPoints: 0}), false);
  assert.equal(isHandheld({userAgent: 'Windows NT 10.0', userAgentData: {mobile: false}}), false);
});
test('sentencepiece vocabulary is read; a changed engine build is refused', () => {
  const piece = Buffer.from('▁神'), score = Buffer.alloc(4); score.writeFloatLE(-1.5);
  const inner = Buffer.concat([Buffer.from([10, piece.length]), piece, Buffer.from([21]), score]);
  assert.equal(bpeVocab(Buffer.concat([Buffer.from([10, inner.length]), inner])), '▁神\t-1.5\n');
  assert.throws(() => browserEngine('something else'), /review scripts\/prepare-asr/);
});
