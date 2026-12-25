#!/usr/bin/env node
// Writes a deterministic generated vault of <n> notes to <outDir>, which must be inside bench/.
// Usage: node scripts/gen-vault.mjs <n> bench/vault-<n>
// Output: <outDir>/**/*.md plus <outDir>/expected.json = { notes, uniqueUndirectedLinks, folders }.
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const PROJECT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const BENCH = join(PROJECT, "bench");
const ROOT_NOTES = 3;
const FOLDER_COUNT = 16;
const SEED = 20260101;

function fail(message) {
  console.error(message);
  process.exit(1);
}

const [, , countArg, outArg] = process.argv;
const n = Number(countArg);
if (!Number.isInteger(n) || n < ROOT_NOTES + FOLDER_COUNT) {
  fail(`usage: node scripts/gen-vault.mjs <n >= ${ROOT_NOTES + FOLDER_COUNT}> bench/vault-<n>`);
}
if (!outArg) fail("missing outDir");
const outDir = resolve(PROJECT, outArg);
const inside = relative(BENCH, outDir);
if (!inside || inside.startsWith("..") || isAbsolute(inside)) {
  fail(`refusing outDir outside bench/: ${outDir}`);
}

// mulberry32: small seeded PRNG, so the same n always yields the same vault.
function mulberry32(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rnd = mulberry32(SEED);

// Folder k has weight 1/(k+1): a few big folders, many small ones.
const folderNames = Array.from({ length: FOLDER_COUNT }, (_, k) => `Folder-${String(k).padStart(2, "0")}`);
const weights = folderNames.map((_, k) => 1 / (k + 1));
const weightSum = weights.reduce((a, b) => a + b, 0);
function pickFolder() {
  let x = rnd() * weightSum;
  for (let k = 0; k < weights.length; k++) {
    x -= weights[k];
    if (x < 0) return k;
  }
  return weights.length - 1;
}

// Every note: its folder key ("" for root, else the folder name) and its path.
const notes = [];
for (let i = 0; i < n; i++) {
  let folder = "";
  if (i >= ROOT_NOTES) {
    const k = i - ROOT_NOTES;
    // The first 16 non-root notes seed one folder each, so every folder exists.
    folder = folderNames[k < FOLDER_COUNT ? k : pickFolder()];
  }
  const id = `note-${i}`;
  notes.push({ i, id, folder, path: folder ? `${folder}/${id}.md` : `${id}.md` });
}

const byFolder = new Map();
for (const note of notes) byFolder.set(note.folder, [...(byFolder.get(note.folder) ?? []), note.i]);

// Each note links to 0-5 others, 75% of the time inside its own folder.
const outgoing = notes.map(() => new Set());
for (const note of notes) {
  const same = byFolder.get(note.folder);
  const k = Math.floor(rnd() * 6);
  for (let j = 0; j < k; j++) {
    const pool = rnd() < 0.75 && same.length > 1 ? same : notes.map((x) => x.i);
    const target = pool[Math.floor(rnd() * pool.length)];
    if (target !== note.i) outgoing[note.i].add(target);
  }
}

const pairs = new Set();
for (const note of notes) {
  for (const t of outgoing[note.i]) pairs.add(note.i < t ? `${note.i}-${t}` : `${t}-${note.i}`);
}

for (const note of notes) {
  const dir = join(outDir, dirname(note.path));
  mkdirSync(dir, { recursive: true });
  const links = [...outgoing[note.i]].sort((a, b) => a - b).map((t) => `- [[note-${t}]]`);
  const body = links.length ? links.join("\n") : "No links.";
  writeFileSync(join(outDir, note.path), `---\ntags: [note]\n---\n\n# ${note.id}\n\n${body}\n`);
}

const folders = new Set(notes.map((x) => x.folder).filter((f) => f !== "")).size;
writeFileSync(
  join(outDir, "expected.json"),
  `${JSON.stringify({ notes: n, uniqueUndirectedLinks: pairs.size, folders }, null, 2)}\n`,
);
console.log(`wrote ${n} notes to ${outDir}: ${pairs.size} unique links, ${folders} folders`);
