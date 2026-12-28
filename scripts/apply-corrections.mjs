// Apply the live caption corrections (exact glossary, then same-sound church terms) to recognized segments,
// exactly as public/app.js does for each caption. Input/output JSON on stdin/stdout:
//   in:  {"segments": ["text", ...], "glossary": "optional textarea content", "term_set": "all"|"core", "near": false,
//         "outline": "optional outline text (this meeting's terms; near sounds only for built-in terms it uses)",
//         "verses": optional [{book, chapter, verse, text}] (verse alignment, as /api/verses gives the host)}
//   out also: "aligned" (text after verse alignment, without the reference label) and "alignments" ([{label, identity}|null])
//   out: {"glossary": [...], "phonetic": [...], "changes": [[{from,to,index}], ...]}
import {readFileSync} from 'node:fs';
import {startingGlossary, parseGlossary, correctText} from '../glossary.js';
import {correctCaptionText, learnedOptions} from '../public/learn.js';
import * as pinyinData from '../public/pinyin-zh.js';
import {DEFAULT_TERMS, CORE_DEFAULT_TERMS, NEAR_SKIP, loadPinyin, parseTerms} from '../public/phonetic.js';
import {parseOutline, correctionOptions} from '../public/outline.js';
import {alignCaption, preparePassages} from '../public/verse-align.js';

const input = JSON.parse(readFileSync(0, 'utf8'));
if (!Array.isArray(input.segments) || input.segments.some(s => typeof s !== 'string')) throw new Error('Expected {segments: string[]}');
// Default = the website's starting glossary box (empty), so the evaluation matches what visitors get.
const textarea = typeof input.glossary === 'string' ? input.glossary : startingGlossary.map(pair => pair.join('=')).join('\n');
// term_set 'core' = books + church terms only (for comparing the effect of Bible names).
const base = input.term_set === 'core' ? CORE_DEFAULT_TERMS : DEFAULT_TERMS;
loadPinyin(pinyinData);
const outline = typeof input.outline === 'string' && input.outline.trim()
  ? parseOutline(input.outline, {common: new Set(pinyinData.COMMON.split('|')), known: DEFAULT_TERMS}) : null;
const options = correctionOptions(outline, {nearSkip: NEAR_SKIP});
const pairs = parseGlossary(textarea);
const learned = learnedOptions(pairs, {known: DEFAULT_TERMS, common: new Set(pinyinData.COMMON.split('|')), nearSkip: NEAR_SKIP});
const terms = [...base, ...options.terms, ...parseTerms(textarea), ...learned.terms];
const nearTerms = options.nearTerms || learned.nearTerms.length ? new Set([...(options.nearTerms || []), ...learned.nearTerms]) : null;
const passages = Array.isArray(input.verses) ? preparePassages(input.verses) : null;
const glossary = [], phonetic = [], changes = [], aligned = [], alignments = [];
for (const segment of input.segments) {
  const exact = correctText(segment, pairs);
  const result = correctCaptionText(segment, {glossary: pairs, terms, options: nearTerms ? {nearTerms} : {near: input.near === true}});
  glossary.push(exact); phonetic.push(result.text); changes.push(result.changes);
  if (passages) {
    const verse = alignCaption(result.text, passages);
    aligned.push(verse ? verse.text : result.text); alignments.push(verse && {label: verse.label, identity: verse.identity});
  }
}
process.stdout.write(JSON.stringify({glossary, phonetic, changes, terms, ...(passages ? {aligned, alignments} : {}),
  outline: outline && {title: outline.title, terms: outline.terms, known: outline.known, refs: outline.refs.length}}));
