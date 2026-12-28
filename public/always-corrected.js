// Kept out of church-terms.js, whose string literals are read as the term list by the Python scripts.
// Everyday words that in meetings are misrecognitions and are always corrected (for display in the settings;
// the rule itself is MISSPELLINGS in scripts/build-pinyin-table.py, kept equal by test/phonetic.test.js).
export const ALWAYS_CORRECTED = {'創世紀': '創世記', '照會': '召會', '真言': '箴言', '腈綸': '經綸', '伸延': '申言',
  '征戰': '爭戰', '奧秘': '奧祕', '意象': '異象', '西安': '錫安', '工藝': '公義', '實話': '實化'};
// Spellings of other Bible translations, replaced by the Recovery Version's (they do not sound the same, so the
// same-sound rule cannot do it). Confirmed by the owner (2026-12-28) from a meeting recording.
export const OTHER_SPELLINGS = {'諾亞': '挪亞'};
