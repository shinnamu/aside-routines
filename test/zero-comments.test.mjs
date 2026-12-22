import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

function scanJsComments(text) {
  const hits = [];
  const stack = ["code"];
  let i = 0;
  let line = 1;
  const n = text.length;
  let lastToken = "";
  const regexAllowedAfter = new Set([
    "", "(", ",", "=", ":", "[", "!", "&", "|", "?", "{", "}", ";",
    "+", "-", "*", "%", "^", "~", "<", ">", "return", "typeof", "case",
    "=>", "in", "of", "delete", "void", "new", "instanceof", "yield", "await", "else", "do",
  ]);
  const tok = (ch) => {
    if (/[A-Za-z0-9_$]/.test(ch)) lastToken = (lastToken + ch).slice(-20);
    else if (!/\s/.test(ch)) lastToken = ch;
  };
  if (text.startsWith("#!")) {
    while (i < n && text[i] !== "\n") i += 1;
  }
  while (i < n) {
    const ch = text[i];
    const next = text[i + 1];
    if (ch === "\n") line += 1;
    const top = stack[stack.length - 1];
    if (top === "template") {
      if (ch === "\\") { i += 2; continue; }
      if (ch === "`") { stack.pop(); lastToken = "str"; i += 1; continue; }
      if (ch === "$" && next === "{") { stack.push("code"); i += 2; continue; }
      i += 1;
      continue;
    }
    if (top === "string") {
      if (ch === "\\") { i += 2; continue; }
      if (ch === stack.quote) { stack.pop(); lastToken = "str"; }
      i += 1;
      continue;
    }
    if (top === "regex") {
      if (ch === "\\") { i += 2; continue; }
      if (ch === "[") { stack.push("regexclass"); i += 1; continue; }
      if (ch === "/") {
        stack.pop();
        lastToken = "str";
        i += 1;
        while (i < n && /[a-z]/i.test(text[i])) i += 1;
        continue;
      }
      i += 1;
      continue;
    }
    if (top === "regexclass") {
      if (ch === "\\") { i += 2; continue; }
      if (ch === "]") stack.pop();
      i += 1;
      continue;
    }
    if (ch === "/" && next === "/") {
      const startLine = line;
      while (i < n && text[i] !== "\n") i += 1;
      hits.push(startLine);
      continue;
    }
    if (ch === "/" && next === "*") {
      hits.push(line);
      i += 2;
      while (i < n && !(text[i] === "*" && text[i + 1] === "/")) {
        if (text[i] === "\n") line += 1;
        i += 1;
      }
      i += 2;
      continue;
    }
    if (ch === "'" || ch === '"') {
      stack.push("string");
      stack.quote = ch;
      i += 1;
      continue;
    }
    if (ch === "`") {
      stack.push("template");
      i += 1;
      continue;
    }
    if (ch === "/" && next !== "/" && next !== "*" && regexAllowedAfter.has(lastToken)) {
      stack.push("regex");
      i += 1;
      continue;
    }
    if (ch === "}" && stack.length > 1 && top === "code") {
      stack.pop();
      lastToken = "str";
      i += 1;
      continue;
    }
    if (!/\s/.test(ch)) tok(ch);
    i += 1;
  }
  return hits;
}

function scanShellComments(text) {
  const hits = [];
  const lines = text.split("\n");
  for (let idx = 0; idx < lines.length; idx += 1) {
    const line = lines[idx];
    if (idx === 0 && line.startsWith("#!")) continue;
    if (/^\s*#/.test(line)) {
      hits.push(idx + 1);
      continue;
    }
    let state = "code";
    let quote = "";
    for (let j = 0; j < line.length; j += 1) {
      const c = line[j];
      if (state === "code") {
        if (c === "'" || c === '"') {
          state = "str";
          quote = c;
          continue;
        }
        if (c === "#" && (j === 0 || line[j - 1] === " " || line[j - 1] === "\t")) {
          hits.push(idx + 1);
          break;
        }
      } else if (c === quote) {
        state = "code";
      }
    }
  }
  return hits;
}

function commentLines(file, text) {
  if (file === "bin/aside-routines" || /\.(mjs|js)$/.test(file)) return scanJsComments(text);
  if (file.endsWith(".sh")) return scanShellComments(text);
  return [];
}

test("zero comments across all code, CLI, shell, and test files", () => {
  const files = execFileSync("git", ["ls-files", "-co", "--exclude-standard"], { cwd: ROOT, encoding: "utf8" })
    .split("\n")
    .filter((file) => Boolean(file) && existsSync(path.join(ROOT, file)))
    .filter((file) => file === "bin/aside-routines" || /\.(mjs|js|sh)$/.test(file));
  assert.ok(files.length > 0, "expected code files to scan");
  const offenders = [];
  for (const file of files) {
    const text = readFileSync(path.join(ROOT, file), "utf8");
    for (const line of commentLines(file, text)) {
      offenders.push(`${file}:${line}`);
    }
  }
  assert.deepEqual(offenders, [], `comments found:\n${offenders.join("\n")}`);
});

test("comment scanner handles strings, regexes, URLs, and shebangs cleanly", () => {
  const sample = [
    "#!/usr/bin/env node",
    'const a = "https://example.com/x";',
    "const b = `https://example.com/${id}`;",
    "const c = /\\/\\/(yes)/;",
    "const d = 'not // a comment';",
    "/* real */ const e = 1;",
    "const f = 2; // trailing",
  ].join("\n");
  assert.deepEqual(scanJsComments(sample), [6, 7]);
});
