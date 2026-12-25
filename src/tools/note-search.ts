// Pure note search for the floating panel: no Obsidian, no DOM. The plugin instance builds the docs
// from its metadataCache (and, later, file bodies); the page only shows what rankNotes returns.

export interface SearchDoc {
  id: string;
  title: string;
  folder: string;
  aliases: string[];
  headings: string[];
  tags: string[];
  body?: string;
  mtime: number;
}
/** snippet: plain text, at most 120 characters, around the first body match, or "" when the match is in the title (or elsewhere than the body). */
export interface SearchHit {
  id: string;
  score: number;
  snippet: string;
}

// ---- folding: lower case, no diacritics (macOS file names arrive decomposed)

const ASCII = /^[\x00-\x7f]*$/;
const MARKS = /\p{M}/gu;
const fold = (s: string): string => (ASCII.test(s) ? s.toLowerCase() : s.normalize("NFD").replace(MARKS, "").toLowerCase());

/** The folded text plus, for each folded UTF-16 unit, where it starts and ends in the original. */
interface Folded {
  f: string;
  from: number[] | null; // null: the folded text is the original, unit for unit
  to: number[] | null;
}
function foldMap(text: string): Folded {
  if (ASCII.test(text)) return { f: text.toLowerCase(), from: null, to: null };
  let f = "";
  const from: number[] = [];
  const to: number[] = [];
  let i = 0;
  for (const ch of text) {
    const g = fold(ch);
    for (let k = 0; k < g.length; k++) {
      from.push(i);
      to.push(i + ch.length);
    }
    f += g;
    i += ch.length;
  }
  return { f, from, to };
}

const isWordChar = (c: string): boolean => /[\p{L}\p{N}]/u.test(c);

function queryWords(query: string): string[] {
  const out: string[] = [];
  for (const w of fold(query).split(/\s+/)) {
    const t = w.replace(/^#+/, "");
    if (t && !out.includes(t)) out.push(t);
  }
  return out;
}

// ---- scoring

/** Per-field scores for a match at the start / at the start of a word / inside a word. */
const TITLE = [800, 600, 450] as const;
const ALIAS = [560, 420, 315] as const;
const HEAD = [300, 260, 200] as const;
const TAG = [290, 250, 190] as const;
const FOLDER = [140, 120, 90] as const;
const BODY = 60; // plus a log-scaled bonus for repeated hits, at most BODY_BONUS
const BODY_BONUS = 40;
const BODY_COUNT_CAP = 64;
const EXACT_TITLE = 300; // the whole query is the title
const PREFIX_TITLE = 150; // several words, and the title starts with all of them
const RECENT_BOOST = 90; // the most recently opened note; falls by RECENT_DECAY per position
const RECENT_DECAY = 0.82;
const MTIME_BOOST = 25; // edited just now; halves every MTIME_HALF_DAYS
const MTIME_HALF_DAYS = 30;
const DAY = 86400000;
const SNIPPET_MAX = 120;
const SNIPPET_BEFORE = 40;
const SNIPPETS_FOR = 50; // only the best hits get one: the panel shows 20

interface Prepared {
  title: string;
  aliases: string[];
  headings: string[];
  tags: string[];
  folder: string;
  body: string | undefined;
}
const prepared = new WeakMap<SearchDoc, { src: string | undefined; p: Prepared }>();

function prepare(d: SearchDoc): Prepared {
  const hit = prepared.get(d);
  if (hit && hit.src === d.body) return hit.p;
  const p: Prepared = {
    title: fold(d.title),
    aliases: d.aliases.map(fold),
    headings: d.headings.map(fold),
    tags: d.tags.map((t) => fold(t).replace(/^#+/, "")),
    folder: fold(d.folder),
    body: d.body === undefined ? undefined : fold(d.body),
  };
  prepared.set(d, { src: d.body, p });
  return p;
}

/** 0 none, 1 start of the field, 2 start of a word, 3 inside a word (smaller is better). */
function tier(field: string, w: string): 0 | 1 | 2 | 3 {
  let at = field.indexOf(w);
  if (at < 0) return 0;
  if (at === 0) return 1;
  let inside = true;
  while (at >= 0) {
    if (!isWordChar(field[at - 1] ?? " ")) {
      inside = false;
      break;
    }
    at = field.indexOf(w, at + 1);
  }
  return inside ? 3 : 2;
}
const best = (fields: string[], w: string): 0 | 1 | 2 | 3 => {
  let b: 0 | 1 | 2 | 3 = 0;
  for (const f of fields) {
    const t = tier(f, w);
    if (t && (!b || t < b)) b = t;
  }
  return b;
};

function countIn(text: string, w: string): number {
  let n = 0;
  for (let at = text.indexOf(w); at >= 0 && n < BODY_COUNT_CAP; at = text.indexOf(w, at + w.length)) n++;
  return n;
}

/**
 * Notes matching every word of the query (in the title, aliases, headings, tags, folder or body),
 * best first. Title beats aliases, which beat headings and tags, then folder, then body; within a
 * field an exact title beats a prefix, a word start, and a match inside a word. Notes in `recent`
 * (most recent first) and recently edited notes get a boost that never outweighs a better field.
 * Ties go by title, then id, so the order never changes between runs.
 */
export function rankNotes(docs: SearchDoc[], query: string, recent: string[], now: number): SearchHit[] {
  const words = queryWords(query);
  if (!words.length) return [];
  const whole = words.join(" ");
  const rank = new Map<string, number>();
  recent.forEach((id, i) => {
    if (!rank.has(id)) rank.set(id, i);
  });
  const found: Array<{ d: SearchDoc; p: Prepared; score: number; bodyWords: string[] }> = [];
  for (const d of docs) {
    const p = prepare(d);
    let score = 0;
    let bodyWords: string[] | null = null;
    let ok = true;
    for (const w of words) {
      let s = 0;
      const t = tier(p.title, w);
      if (t) s = TITLE[t - 1];
      const a = best(p.aliases, w);
      if (a && ALIAS[a - 1] > s) s = ALIAS[a - 1];
      const h = best(p.headings, w);
      if (h && HEAD[h - 1] > s) s = HEAD[h - 1];
      const g = best(p.tags, w);
      if (g && TAG[g - 1] > s) s = TAG[g - 1];
      const f = tier(p.folder, w);
      if (f && FOLDER[f - 1] > s) s = FOLDER[f - 1];
      if (!s && p.body !== undefined) {
        const n = countIn(p.body, w);
        if (n) {
          s = BODY + Math.min(BODY_BONUS, 12 * Math.log2(1 + n));
          (bodyWords ??= []).push(w);
        }
      }
      if (!s) {
        ok = false;
        break;
      }
      score += s;
    }
    if (!ok) continue;
    if (p.title === whole) score += EXACT_TITLE;
    else if (words.length > 1 && p.title.startsWith(whole)) score += PREFIX_TITLE;
    const r = rank.get(d.id);
    if (r !== undefined) score += RECENT_BOOST * Math.pow(RECENT_DECAY, r);
    if (d.mtime > 0) score += MTIME_BOOST * Math.pow(0.5, Math.max(0, now - d.mtime) / DAY / MTIME_HALF_DAYS);
    found.push({ d, p, score, bodyWords: bodyWords ?? [] });
  }
  found.sort((a, b) => b.score - a.score || (a.p.title < b.p.title ? -1 : a.p.title > b.p.title ? 1 : 0) || (a.d.title < b.d.title ? -1 : a.d.title > b.d.title ? 1 : 0) || (a.d.id < b.d.id ? -1 : a.d.id > b.d.id ? 1 : 0));
  return found.map((x, i) => ({ id: x.d.id, score: x.score, snippet: i < SNIPPETS_FOR && x.bodyWords.length && x.d.body ? snippetOf(x.d.body, x.bodyWords) : "" }));
}

// ---- snippets and highlighting

function firstMatch(text: string, words: string[]): number {
  const fm = foldMap(text);
  let at = -1;
  for (const w of words) {
    const i = fm.f.indexOf(w);
    if (i >= 0 && (at < 0 || i < at)) at = i;
  }
  return at < 0 ? -1 : fm.from ? fm.from[at] : at;
}

/** Plain text of about SNIPPET_MAX characters around the first match: markdown marks dropped, white space collapsed. */
function snippetOf(body: string, words: string[]): string {
  const at = firstMatch(body, words);
  if (at < 0) return "";
  const from = Math.max(0, at - SNIPPET_BEFORE * 2);
  const raw = body.slice(from, from + SNIPPET_MAX * 3);
  const text = raw
    .replace(/!?\[\[([^\]|]*\|)?([^\]]*)\]\]/g, "$2")
    .replace(/[*`#>\[\]]/g, "")
    .replace(/\s+/g, " ")
    .replace(/^ /, "");
  const m = Math.max(0, firstMatch(text, words));
  let start = Math.max(0, m - SNIPPET_BEFORE);
  const pre = start > 0 || from > 0 ? "\u2026" : "";
  if (!pre) start = 0;
  const room = SNIPPET_MAX - pre.length;
  let chunk = text.slice(start, start + room);
  if (start + room < text.length || from + raw.length < body.length) chunk = chunk.slice(0, room - 1) + "\u2026";
  if (/[\ud800-\udbff]$/.test(chunk.replace(/\u2026$/, ""))) chunk = chunk.replace(/[\ud800-\udbff]\u2026?$/, "\u2026");
  return (pre + chunk).trim();
}

/** Where the query's words occur in `text` (case and diacritics ignored), as merged [start, end) ranges of the original text. */
export function matchRanges(text: string, query: string): Array<[number, number]> {
  const words = queryWords(query);
  if (!words.length || !text) return [];
  const fm = foldMap(text);
  const spans: Array<[number, number]> = [];
  for (const w of words) {
    for (let at = fm.f.indexOf(w); at >= 0; at = fm.f.indexOf(w, at + 1)) {
      const end = at + w.length - 1;
      spans.push([fm.from ? fm.from[at] : at, fm.to ? fm.to[end] : end + 1]);
    }
  }
  spans.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const out: Array<[number, number]> = [];
  for (const s of spans) {
    const last = out[out.length - 1];
    if (last && s[0] <= last[1]) last[1] = Math.max(last[1], s[1]);
    else out.push([s[0], s[1]]);
  }
  return out;
}
