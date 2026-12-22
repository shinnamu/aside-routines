import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

const PERSONAL_HANDLE = ["namu", "shin"].join("");
const PERSONAL_HOST = ["Hello", "1"].join("-");
const KEYCHAIN_TOKEN_A = ["routines", "slack", "bot"].join("-");
const KEYCHAIN_TOKEN_B = ["routines", "slack", "app"].join("-");
const KEYCHAIN_TOKEN_C = ["hello", "phone", "slack"].join("-");

const FORBIDDEN_PATTERNS = [
  { name: "macos-user-path", re: /\/Users\/[A-Za-z0-9._-]+/ },
  { name: "linux-user-path", re: /\/home\/[A-Za-z0-9._-]+/ },
  { name: "personal-handle", re: new RegExp(PERSONAL_HANDLE, "i") },
  { name: "personal-host", re: new RegExp(`\\b${PERSONAL_HOST}\\b`, "i") },
  { name: "keychain-bot", re: new RegExp(KEYCHAIN_TOKEN_A, "i") },
  { name: "keychain-app", re: new RegExp(KEYCHAIN_TOKEN_B, "i") },
  { name: "keychain-phone", re: new RegExp(KEYCHAIN_TOKEN_C, "i") },
  { name: "real-slack-bot-token", re: /\bxoxb-\d{6,}/ },
  { name: "real-slack-user-token", re: /\bxoxp-\d{6,}/ },
  { name: "real-slack-app-token", re: /\bxapp-\d-[A-Z0-9]{6,}/ },
  { name: "real-slack-id", re: /\b[UCGTW]0[A-Z0-9]{8,}\b/ },
];

function scanFiles(files) {
  const offenders = [];
  for (const file of files) {
    const text = readFileSync(path.join(ROOT, file), "utf8");
    for (const rule of FORBIDDEN_PATTERNS) {
      if (rule.re.test(text)) {
        offenders.push(`${file} (${rule.name})`);
      }
    }
  }
  return offenders;
}

test("repository files contain zero personal paths, hostnames, Slack IDs, or tokens", () => {
  const files = execFileSync("git", ["ls-files", "-co", "--exclude-standard"], { cwd: ROOT, encoding: "utf8" })
    .split("\n")
    .filter((file) => Boolean(file) && existsSync(path.join(ROOT, file)));
  assert.ok(files.length > 0, "expected repository files to scan");
  const offenders = scanFiles(files);
  assert.deepEqual(offenders, [], `potential leaks found:\n${offenders.join("\n")}`);
});

test("npm pack --dry-run file list includes .env.example and contains zero leaks", () => {
  const npmBin = process.platform === "win32" ? "npm.cmd" : "npm";
  const raw = execFileSync(npmBin, ["pack", "--dry-run", "--ignore-scripts", "--json"], {
    cwd: ROOT,
    encoding: "utf8",
    shell: process.platform === "win32",
  });
  const parsed = JSON.parse(raw);
  const packs = Array.isArray(parsed) ? parsed : Object.values(parsed || {});
  assert.ok(packs.length > 0, "expected npm pack output");
  const packedFiles = packs.flatMap((entry) => (entry?.files || []).map((f) => f.path)).filter(Boolean);
  assert.ok(packedFiles.length > 0, "expected packed files");
  assert.equal(packedFiles.includes(".env.example"), true, ".env.example must be included in npm pack");
  const offenders = scanFiles(packedFiles);
  assert.deepEqual(offenders, [], `potential leaks in packed files:\n${offenders.join("\n")}`);
});
