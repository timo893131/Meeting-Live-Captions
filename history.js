// Captions of one room, kept for the whole meeting (shared by server.js and cloudflare/worker.js).
export const MAX_LINES = 10000, MAX_CHARS = 1000000;  // far above a 12-hour room; only a guard against abuse
const PAGE_LINES = 200, PAGE_CHARS = 60000;

/** The newest entries before the one with id `before` (or the very newest): {entries, more}. */
export function historyPage(history, before) {
  let end = history.length;
  if (before !== undefined) {
    end = history.findLastIndex(entry => entry.id === before);
    if (end < 0) return {entries: [], more: false};
  }
  let start = end, chars = 0;
  while (start > 0 && end - start < PAGE_LINES) {
    chars += history[start - 1].text.length;
    if (chars > PAGE_CHARS && start < end) break;
    start--;
  }
  return {entries: history.slice(start, end), more: start > 0};
}
