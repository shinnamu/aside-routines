import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const SRC_DIR = path.join(ROOT, "src");

const EXPECTED_SRC_FILES = [
  "blocks.mjs",
  "cli.mjs",
  "config.mjs",
  "deliver.mjs",
  "home.mjs",
  "index.mjs",
  "post.mjs",
  "receiver.mjs",
  "slack.mjs",
  "store.mjs",
];

const ENV_ALLOWED = new Set(["cli.mjs", "config.mjs"]);

test("src/ contains 10 flat single-word .mjs modules with no subdirectories", () => {
  const entries = readdirSync(SRC_DIR, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  const dirs = entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name);
  assert.deepEqual(dirs, [], `unexpected subdirectories in src/: ${dirs.join(", ")}`);
  assert.deepEqual(entries.map((entry) => entry.name), EXPECTED_SRC_FILES);
});

test("process.env is read only in bin/, src/cli.mjs, and src/config.mjs", () => {
  const offenders = [];
  for (const file of EXPECTED_SRC_FILES) {
    if (ENV_ALLOWED.has(file)) continue;
    const text = readFileSync(path.join(SRC_DIR, file), "utf8");
    if (/\bprocess\.env\b/.test(text)) offenders.push(`src/${file}`);
  }
  assert.deepEqual(offenders, [], `process.env referenced inside pure library modules: ${offenders.join(", ")}`);
});

test("package.json exports only the root entrypoint and removes ON_ACTION_CMD everywhere", async () => {
  const pkg = JSON.parse(readFileSync(path.join(ROOT, "package.json"), "utf8"));
  assert.deepEqual(pkg.exports, { ".": "./src/index.mjs" });
  assert.equal(pkg.files.includes(".env.example"), true);

  const pub = await import("../src/index.mjs");
  assert.deepEqual(
    Object.keys(pub).sort(),
    [
      "buildCollapsedMessage",
      "buildPostBlocks",
      "composePost",
      "createReceiver",
      "loadConfig",
      "readRoutines",
      "renderManifestText",
      "validatePost",
    ],
  );

  for (const file of EXPECTED_SRC_FILES) {
    const text = readFileSync(path.join(SRC_DIR, file), "utf8");
    assert.equal(text.includes("ON_ACTION_CMD"), false, `src/${file} must not reference ON_ACTION_CMD`);
    assert.equal(text.includes("splitCommandLine"), false, `src/${file} must not reference splitCommandLine`);
    assert.equal(text.includes("commandArgv"), false, `src/${file} must not reference commandArgv`);
  }
});
