// Copies the built plugin into the TEST vault (the SECOND_SIGHT_TEST_VAULT environment variable, or the
// path in a ".test-vault" file at the project root, which is never committed), or into one other target folder given as the first
// argument, which must be inside this project (for example `npm run install-test -- bench/vault-1000`,
// a generated vault that holds only generated notes). Never touches any other vault.
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import process from "node:process";

const PLUGIN_ID = "second-sight";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
// The target: the test vault copy by default, or a folder inside the project (the generated bench vaults only).
const arg = process.argv[2];
const saved = join(projectRoot, ".test-vault");
let TEST_VAULT = process.env.SECOND_SIGHT_TEST_VAULT ?? (existsSync(saved) ? readFileSync(saved, "utf8").trim() : "");
if (!arg && (!TEST_VAULT || !existsSync(join(TEST_VAULT, ".obsidian")))) {
  console.error("No test vault: set SECOND_SIGHT_TEST_VAULT, or name a generated vault, for example bench/vault-1000.");
  process.exit(1);
}
if (arg) {
  TEST_VAULT = resolve(projectRoot, arg);
  const benchRoot = join(projectRoot, "bench") + sep;
  if (!TEST_VAULT.startsWith(benchRoot) || !existsSync(TEST_VAULT)) {
    console.error(`REFUSED: ${TEST_VAULT} is not an existing folder inside ${benchRoot}`);
    process.exit(1);
  }
}
const pluginDir = join(TEST_VAULT, ".obsidian", "plugins", PLUGIN_ID);
const communityPluginsFile = join(TEST_VAULT, ".obsidian", "community-plugins.json");

// Guard: every target must resolve inside the test vault.
function guard(target) {
  const abs = resolve(target);
  const root = TEST_VAULT.endsWith(sep) ? TEST_VAULT : TEST_VAULT + sep;
  if (!abs.startsWith(root)) {
    console.error(`REFUSED: ${abs} is outside the test vault ${TEST_VAULT}`);
    process.exit(1);
  }
  return abs;
}

const files = ["manifest.json", "main.js", "styles.css"].map((name) => ({
  src: join(projectRoot, name),
  dest: guard(join(pluginDir, name)),
}));

for (const f of files) {
  if (!existsSync(f.src)) {
    console.error(`Missing build output: ${f.src} (run npm run build first)`);
    process.exit(1);
  }
}

guard(pluginDir);
mkdirSync(pluginDir, { recursive: true });
for (const f of files) {
  copyFileSync(f.src, guard(f.dest));
  console.log(`copied ${f.src} -> ${f.dest}`);
}

// Ensure community-plugins.json is a JSON array containing the plugin id.
guard(communityPluginsFile);
let list = [];
if (existsSync(communityPluginsFile)) {
  const parsed = JSON.parse(readFileSync(communityPluginsFile, "utf8"));
  if (!Array.isArray(parsed)) {
    console.error(`${communityPluginsFile} does not contain a JSON array; refusing to modify it.`);
    process.exit(1);
  }
  list = parsed;
}
if (!list.includes(PLUGIN_ID)) list.push(PLUGIN_ID);
writeFileSync(communityPluginsFile, JSON.stringify(list, null, 2) + "\n", "utf8");
console.log(`community-plugins.json: ${JSON.stringify(list)}`);
