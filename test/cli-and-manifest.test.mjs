import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { renderManifestText, runCli } from "../src/cli.mjs";
import { defaultStateDir, expandHome, parsePositiveInt } from "../src/config.mjs";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const BIN = path.join(ROOT, "bin", "aside-routines");

function createBufferStream() {
  let content = "";
  return {
    write(chunk) {
      content += String(chunk);
    },
    text() {
      return content;
    },
  };
}

async function execFixtureSql(dbPath, sql) {
  const sqliteMod = await import("node:sqlite").catch(() => null);
  if (typeof sqliteMod?.DatabaseSync === "function") {
    const db = new sqliteMod.DatabaseSync(dbPath);
    try {
      db.exec(sql);
    } finally {
      db.close();
    }
    return;
  }
  execFileSync("sqlite3", [dbPath, sql], { encoding: "utf8" });
}

async function makeTempDb(dir, { includeChannelTables = true } = {}) {
  const dbPath = path.join(dir, "state.db");
  const stmts = [
    `CREATE TABLE routines (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      status TEXT NOT NULL,
      rrule TEXT,
      next_run_at TEXT,
      prompt TEXT,
      session_config TEXT,
      channel_id TEXT,
      deleted_at TEXT
    );`,
    `CREATE TABLE sessions (
      id TEXT PRIMARY KEY,
      routine_id TEXT,
      title TEXT,
      status TEXT,
      created_at INTEGER,
      updated_at INTEGER
    );`,
    `INSERT INTO routines (id, name, status, rrule, next_run_at, prompt, session_config, channel_id, deleted_at)
    VALUES ('rt_1', 'Daily digest', 'active', 'RRULE:FREQ=DAILY;BYHOUR=9', '2026-12-23T09:00:00Z', 'PRIVATE_PROMPT_SECRET', NULL, 'CCHAN0001', NULL);`,
  ];
  if (includeChannelTables) {
    stmts.push(
      `CREATE TABLE channel_connections (
        id TEXT PRIMARY KEY,
        platform TEXT NOT NULL,
        display_name TEXT,
        config_json TEXT,
        bot_user_id TEXT,
        bot_name TEXT,
        enabled INTEGER,
        status TEXT,
        created_at INTEGER,
        updated_at INTEGER
      );`,
      `CREATE TABLE channel_policies (
        connection_id TEXT PRIMARY KEY,
        policy_json TEXT,
        updated_at INTEGER
      );`,
      `INSERT INTO channel_connections (id, platform, display_name, config_json, bot_user_id, bot_name, enabled, status, created_at, updated_at)
      VALUES ('conn_1', 'slack', 'Test', '{"botToken":"xoxb-secret-conn-value"}', 'UBOTCHECK1', 'Aside', 1, 'connected', 1766400000, 1766400000);`,
      `INSERT INTO channel_policies (connection_id, policy_json, updated_at)
      VALUES ('conn_1', '{"group":{"access":"only_me","requireMention":false}}', 1766400000);`,
    );
  }
  await execFixtureSql(dbPath, stmts.join("\n"));
  return dbPath;
}

test("CLI --help, --version, and manifest commands work and safely YAML-encode names including dash, $&, and CRLF templates", () => {
  const help = execFileSync(process.execPath, [BIN, "--help"], { encoding: "utf8" });
  assert.match(help, /aside-routines serve/);
  assert.match(help, /aside-routines post/);
  assert.match(help, /aside-routines check/);
  assert.match(help, /aside-routines manifest/);
  assert.match(help, /--timezone/);
  assert.match(help, /SLACK_WS_IDLE_TIMEOUT_MS/);
  assert.equal(help.includes("ON_ACTION_CMD"), false);

  const version = execFileSync(process.execPath, [BIN, "--version"], { encoding: "utf8" }).trim();
  assert.equal(version, "0.1.0");

  const manifestDefault = execFileSync(process.execPath, [BIN, "manifest"], { encoding: "utf8" });
  assert.match(manifestDefault, /home_tab_enabled:\s*true/);
  assert.match(manifestDefault, /bot:\r?\n\s+- chat:write/);
  assert.match(manifestDefault, /user:\r?\n\s+- chat:write/);

  const manifestCustom = execFileSync(process.execPath, [BIN, "manifest", "--name", "my-routines"], {
    encoding: "utf8",
  });
  assert.match(manifestCustom, /name:\s*my-routines/);
  assert.match(manifestCustom, /user:\r?\n\s+- chat:write/);

  const manifestDash = renderManifestText({ name: "-", displayName: "Ops $&" });
  assert.match(manifestDash, /name:\s*"-"/);
  assert.match(manifestDash, /display_name:\s*"Ops \$&"/);
  assert.equal(manifestDash.includes("display_name: Routines"), false);

  const rawYaml = readFileSync(path.join(ROOT, "apps", "routines.yaml"), "utf8");
  const crlfTemplate = rawYaml.replace(/\r?\n/g, "\r\n");
  const crlfRendered = renderManifestText({ name: "Ops $&", displayName: "-", templateText: crlfTemplate });
  assert.match(crlfRendered, /name: "Ops \$&"\r\n/);
  assert.match(crlfRendered, /display_name: "-"\r\n/);
  assert.match(crlfRendered, /user:\r\n\s+- chat:write\r\n/);

  let rubyAvailable = false;
  try {
    execFileSync("ruby", ["-e", "require 'yaml'; require 'json'"], { stdio: "ignore" });
    rubyAvailable = true;
  } catch {}
  if (rubyAvailable) {
    for (const [candidate, expectedName, expectedDisplay] of [
      [manifestDash, "-", "Ops $&"],
      [crlfRendered, "Ops $&", "-"],
      [renderManifestText({ name: "Ops: Daily", displayName: "Bot: #1" }), "Ops: Daily", "Bot: #1"],
    ]) {
      const parsedJson = execFileSync(
        "ruby",
        ["-ryaml", "-rjson", "-e", "puts JSON.generate(YAML.safe_load(STDIN.read))"],
        { input: candidate, encoding: "utf8" },
      );
      const parsed = JSON.parse(parsedJson);
      assert.equal(parsed.display_information.name, expectedName);
      assert.equal(parsed.features.bot_user.display_name, expectedDisplay);
      assert.deepEqual(parsed.oauth_config.scopes.bot, ["chat:write"]);
      assert.deepEqual(parsed.oauth_config.scopes.user, ["chat:write"]);
    }
  }
});

test("apps/routines.yaml enforces minimal 0.1.0 scopes and matches Create Slack App URL in README.md and README.ko.md byte-for-byte", () => {
  const yaml = readFileSync(path.join(ROOT, "apps", "routines.yaml"), "utf8");
  assert.match(yaml, /home_tab_enabled:\s*true/);
  assert.match(yaml, /messages_tab_enabled:\s*false/);
  assert.match(yaml, /is_enabled:\s*true/);
  assert.match(yaml, /socket_mode_enabled:\s*true/);
  assert.match(yaml, /- app_home_opened/);
  assert.match(yaml, /bot:\r?\n\s+- chat:write/);
  assert.match(yaml, /user:\r?\n\s+- chat:write/);

  for (const forbidden of [
    "/routines",
    "slash_commands",
    "agent_view",
    "commands",
    "im:history",
    "message.im",
    "assistant:write",
    "reactions:read",
    "reactions:write",
    "channels:history",
  ]) {
    assert.equal(yaml.includes(forbidden), false, `apps/routines.yaml must not include ${forbidden}`);
  }

  const normalizedYaml = yaml.replace(/\r\n/g, "\n");
  for (const readmeFile of ["README.md", "README.ko.md"]) {
    const doc = readFileSync(path.join(ROOT, readmeFile), "utf8");
    const matches = [...doc.matchAll(/https:\/\/api\.slack\.com\/apps\?new_app=1&manifest_yaml=[^\s)]+/g)];
    assert.ok(matches.length >= 1, `${readmeFile} must include a pre-filled Create Slack App URL`);
    for (const match of matches) {
      const decoded = new URL(match[0]).searchParams.get("manifest_yaml");
      assert.equal(decoded, normalizedYaml, `${readmeFile} Create Slack App URL must match apps/routines.yaml byte-for-byte`);
    }
  }
});

test("CLI check requires SLACK_USER_TOKEN and auth.test identity match, distinguishes optional warnings, and hides secrets", async () => {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), "aside-routines-cli-"));
  try {
    const dbPath = await makeTempDb(tmpDir);
    const botSecret = "xoxb-secret-check-value";
    const appSecret = "xapp-secret-check-value";
    const userSecret = "xoxp-secret-check-value";

    const matchingAuthApi = async (method, token) => {
      assert.equal(method, "auth.test");
      if (token === botSecret) return { ok: true, team_id: "TWORK0001", user_id: "UBOTSELF1" };
      if (token === userSecret) return { ok: true, team_id: "TWORK0001", user_id: "UOWNER001" };
      return { ok: false, error: "invalid_auth" };
    };

    const stdout = createBufferStream();
    const stderr = createBufferStream();
    const code = await runCli(
      ["check", "--json"],
      {
        SLACK_BOT_TOKEN: botSecret,
        SLACK_APP_TOKEN: appSecret,
        SLACK_USER_TOKEN: userSecret,
        SLACK_OWNER_ID: "UOWNER001",
        ASIDE_STATE_DB: dbPath,
      },
      { stdout, stderr, apiFn: matchingAuthApi },
    );
    assert.equal(code, 0);
    const outText = stdout.text();
    assert.equal(outText.includes(botSecret), false);
    assert.equal(outText.includes(appSecret), false);
    assert.equal(outText.includes(userSecret), false);
    assert.equal(outText.includes("PRIVATE_PROMPT_SECRET"), false);
    assert.equal(outText.includes("xoxb-secret-conn-value"), false);
    assert.equal(outText.includes("UBOTCHECK1"), false);
    const report = JSON.parse(outText);
    assert.equal(report.ok, true);
    assert.equal(report.routines.active, 1);
    assert.equal(report.slackChannel.configured, true);
    assert.equal(report.slackChannel.requireMention, false);

    const missingUserOut = createBufferStream();
    const missingUserCode = await runCli(
      ["check", "--json"],
      {
        SLACK_BOT_TOKEN: botSecret,
        SLACK_APP_TOKEN: appSecret,
        SLACK_OWNER_ID: "UOWNER001",
        ASIDE_STATE_DB: dbPath,
      },
      { stdout: missingUserOut, stderr: createBufferStream(), apiFn: matchingAuthApi },
    );
    assert.equal(missingUserCode, 1);
    const missingUserReport = JSON.parse(missingUserOut.text());
    assert.equal(missingUserReport.ok, false);
    assert.equal(missingUserReport.checks.find((c) => c.name === "slack_user_token")?.required, true);
    assert.equal(missingUserReport.checks.find((c) => c.name === "slack_user_token")?.ok, false);

    const wrongOwnerOut = createBufferStream();
    const wrongOwnerCode = await runCli(
      ["check", "--json"],
      {
        SLACK_BOT_TOKEN: botSecret,
        SLACK_APP_TOKEN: appSecret,
        SLACK_USER_TOKEN: userSecret,
        SLACK_OWNER_ID: "UOWNER001",
        ASIDE_STATE_DB: dbPath,
      },
      {
        stdout: wrongOwnerOut,
        stderr: createBufferStream(),
        apiFn: async (_method, token) => {
          if (token === botSecret) return { ok: true, team_id: "TWORK0001", user_id: "UBOTSELF1" };
          return { ok: true, team_id: "TWORK0001", user_id: "UOTHER999" };
        },
      },
    );
    assert.equal(wrongOwnerCode, 1);
    assert.equal(JSON.parse(wrongOwnerOut.text()).checks.find((c) => c.name === "slack_auth_identity")?.ok, false);

    const wrongTeamOut = createBufferStream();
    const wrongTeamCode = await runCli(
      ["check", "--json"],
      {
        SLACK_BOT_TOKEN: botSecret,
        SLACK_APP_TOKEN: appSecret,
        SLACK_USER_TOKEN: userSecret,
        SLACK_OWNER_ID: "UOWNER001",
        ASIDE_STATE_DB: dbPath,
      },
      {
        stdout: wrongTeamOut,
        stderr: createBufferStream(),
        apiFn: async (_method, token) => {
          if (token === botSecret) return { ok: true, team_id: "TWORK0001", user_id: "UBOTSELF1" };
          return { ok: true, team_id: "TWORK9999", user_id: "UOWNER001" };
        },
      },
    );
    assert.equal(wrongTeamCode, 1);
    assert.equal(JSON.parse(wrongTeamOut.text()).checks.find((c) => c.name === "slack_auth_identity")?.ok, false);

    const badTzOut = createBufferStream();
    const badTzCode = await runCli(
      ["check", "--json", "--timezone", "Not/A_Zone"],
      {
        SLACK_BOT_TOKEN: botSecret,
        SLACK_APP_TOKEN: appSecret,
        SLACK_USER_TOKEN: userSecret,
        SLACK_OWNER_ID: "UOWNER001",
        ASIDE_STATE_DB: dbPath,
      },
      { stdout: badTzOut, stderr: createBufferStream(), apiFn: matchingAuthApi },
    );
    assert.equal(badTzCode, 1);
    const badTzReport = JSON.parse(badTzOut.text());
    assert.equal(badTzReport.checks.find((c) => c.name === "aside_state_db")?.ok, true);
    assert.equal(badTzReport.checks.find((c) => c.name === "timezone")?.ok, false);

    const noChanDir = mkdtempSync(path.join(os.tmpdir(), "aside-routines-nochan-"));
    try {
      const noChanDb = await makeTempDb(noChanDir, { includeChannelTables: false });
      const optWarnOut = createBufferStream();
      const optWarnCode = await runCli(
        ["check"],
        {
          SLACK_BOT_TOKEN: botSecret,
          SLACK_APP_TOKEN: appSecret,
          SLACK_USER_TOKEN: userSecret,
          SLACK_OWNER_ID: "UOWNER001",
          ASIDE_STATE_DB: noChanDb,
        },
        { stdout: optWarnOut, stderr: createBufferStream(), apiFn: matchingAuthApi },
      );
      assert.equal(optWarnCode, 0);
      assert.match(optWarnOut.text(), /\[warn\] aside_slack_connection:/);
    } finally {
      rmSync(noChanDir, { recursive: true, force: true });
    }
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("CLI serve fails closed on missing/invalid SLACK_USER_TOKEN, SLACK_OWNER_ID, or auth.test mismatch", async () => {
  const errMissingUser = createBufferStream();
  const codeMissingUser = await runCli(
    ["serve"],
    {
      SLACK_BOT_TOKEN: "xoxb-test-token",
      SLACK_APP_TOKEN: "xapp-test-token",
      SLACK_OWNER_ID: "UOWNER001",
    },
    { stdout: createBufferStream(), stderr: errMissingUser },
  );
  assert.equal(codeMissingUser, 2);
  assert.match(errMissingUser.text(), /SLACK_USER_TOKEN is required/);

  const errBadOwner = createBufferStream();
  const codeBadOwner = await runCli(
    ["serve"],
    {
      SLACK_BOT_TOKEN: "xoxb-test-token",
      SLACK_APP_TOKEN: "xapp-test-token",
      SLACK_USER_TOKEN: "xoxp-test-token",
      SLACK_OWNER_ID: "not-a-user-id",
    },
    { stdout: createBufferStream(), stderr: errBadOwner },
  );
  assert.equal(codeBadOwner, 2);
  assert.match(errBadOwner.text(), /SLACK_OWNER_ID has invalid format/);

  const errAuthFail = createBufferStream();
  const codeAuthFail = await runCli(
    ["serve"],
    {
      SLACK_BOT_TOKEN: "xoxb-test-token",
      SLACK_APP_TOKEN: "xapp-test-token",
      SLACK_USER_TOKEN: "xoxp-test-token",
      SLACK_OWNER_ID: "UOWNER001",
    },
    {
      stdout: createBufferStream(),
      stderr: errAuthFail,
      apiFn: async (_method, token) => {
        if (token.startsWith("xoxb-")) return { ok: true, team_id: "TTEAM0001", user_id: "UBOT0001" };
        return { ok: true, team_id: "TTEAM0001", user_id: "UWRONG999" };
      },
    },
  );
  assert.equal(codeAuthFail, 2);
  assert.match(errAuthFail.text(), /does not match SLACK_OWNER_ID/);
});

test("CLI redacts token-like strings in unknown command and unknown option stderr errors", async () => {
  const cmdErr = createBufferStream();
  const cmdCode = await runCli(
    ["xoxp-secret-leaked-cmd"],
    {},
    { stdout: createBufferStream(), stderr: cmdErr },
  );
  assert.equal(cmdCode, 2);
  assert.equal(cmdErr.text().includes("xoxp-secret-leaked-cmd"), false);
  assert.match(cmdErr.text(), /\[redacted-token\]/);

  const optErr = createBufferStream();
  const optCode = await runCli(
    ["--xoxb-secret-leaked-opt"],
    {},
    { stdout: createBufferStream(), stderr: optErr },
  );
  assert.equal(optCode, 2);
  assert.equal(optErr.text().includes("xoxb-secret-leaked-opt"), false);
  assert.match(optErr.text(), /\[redacted-token\]/);

  const appErr = createBufferStream();
  const appCode = await runCli(
    ["--xapp-secret-leaked-opt"],
    {},
    { stdout: createBufferStream(), stderr: appErr },
  );
  assert.equal(appCode, 2);
  assert.equal(appErr.text().includes("xapp-secret-leaked-opt"), false);
  assert.match(appErr.text(), /\[redacted-token\]/);
});

test("B6: missing option values before --dry-run fail with exit code 2 and zero API calls", async () => {
  const apiCalls = [];
  const apiFn = async (method, token, body) => {
    apiCalls.push({ method, token, body });
    return { ok: true, ts: "1.1" };
  };

  const err1 = createBufferStream();
  const code1 = await runCli(
    ["post", "CCHAN0001", "--body", "--dry-run"],
    { SLACK_BOT_TOKEN: "xoxb-fake-token" },
    { stdout: createBufferStream(), stderr: err1, apiFn },
  );
  assert.equal(code1, 2);
  assert.match(err1.text(), /missing value for --body/);

  const err2 = createBufferStream();
  const code2 = await runCli(
    ["post", "CCHAN0001", "--thread", "--dry-run", "--body", "secret"],
    { SLACK_BOT_TOKEN: "xoxb-fake-token" },
    { stdout: createBufferStream(), stderr: err2, apiFn },
  );
  assert.equal(code2, 2);
  assert.match(err2.text(), /missing value for --thread/);

  assert.equal(apiCalls.length, 0);
});

test("W3 & B7: post rejects DM/user IDs and malformed tokens with zero network calls and zero token leaks", async () => {
  const apiCalls = [];
  const apiFn = async (method, token, body) => {
    apiCalls.push({ method, token, body });
    return { ok: true, ts: "1.1" };
  };

  const dmErr = createBufferStream();
  const dmCode = await runCli(
    ["post", "DTEST001", "--body", "Q"],
    { SLACK_BOT_TOKEN: "xoxb-fake-token" },
    { stdout: createBufferStream(), stderr: dmErr, apiFn },
  );
  assert.equal(dmCode, 2);
  assert.match(dmErr.text(), /DMs are not supported/);

  const userErr = createBufferStream();
  const userCode = await runCli(
    ["post", "UOWNER001", "--body", "Q"],
    { SLACK_BOT_TOKEN: "xoxb-fake-token" },
    { stdout: createBufferStream(), stderr: userErr, apiFn },
  );
  assert.equal(userCode, 2);

  const badTokErr = createBufferStream();
  const badTokCode = await runCli(
    ["post", "CCHAN0001", "--body", "Q"],
    { SLACK_BOT_TOKEN: "xoxb-fake-secret-999\nextra" },
    { stdout: createBufferStream(), stderr: badTokErr, apiFn },
  );
  assert.equal(badTokCode, 2);
  assert.equal(badTokErr.text().includes("xoxb-fake-secret-999"), false);

  const throwErr = createBufferStream();
  const throwCode = await runCli(
    ["post", "CCHAN0001", "--body", "Q"],
    { SLACK_BOT_TOKEN: "xoxb-valid-token" },
    {
      stdout: createBufferStream(),
      stderr: throwErr,
      apiFn: async () => {
        throw new Error("Headers.append failed for Bearer xoxb-valid-token");
      },
    },
  );
  assert.equal(throwCode, 1);
  assert.equal(throwErr.text().includes("xoxb-valid-token"), false);
  assert.equal(apiCalls.length, 0);
});

test("CLI post --dry-run, --thread long body, and partial reply failure report root ts and failed reply index", async () => {
  const stdout = createBufferStream();
  const stderr = createBufferStream();
  const body = "오늘 배포할까요?\n\n1. 지금 배포\n2. 내일 09:00 배포\n===THREAD===\n체크리스트 통과";
  const code = await runCli(
    ["post", "CCHAN0001", "--dry-run", "--buttons", "auto", "--mention", "승인 필요"],
    { SLACK_OWNER_ID: "UOWNER001" },
    { stdout, stderr, readStdin: async () => body },
  );
  assert.equal(code, 0, stderr.text());
  const parsed = JSON.parse(stdout.text());
  assert.equal(parsed.dryRun, true);
  assert.equal(parsed.root.channel, "CCHAN0001");
  assert.equal(parsed.replies.length, 1);
  assert.equal(parsed.root.blocks.some((b) => b.type === "actions"), true);
  assert.equal(parsed.root.blocks.some((b) => b.block_id === "mention"), true);

  const threadOut = createBufferStream();
  const threadErr = createBufferStream();
  const threadCode = await runCli(
    ["post", "CCHAN0001", "--thread", "1700.001", "--dry-run"],
    {},
    { stdout: threadOut, stderr: threadErr, readStdin: async () => "x".repeat(600) },
  );
  assert.equal(threadCode, 0, threadErr.text());
  const threadParsed = JSON.parse(threadOut.text());
  assert.equal(threadParsed.root.thread_ts, "1700.001");
  assert.equal(threadParsed.root.text.length, 600);

  const partialOut = createBufferStream();
  const partialErr = createBufferStream();
  let callNum = 0;
  const partialCode = await runCli(
    ["post", "CCHAN0001", "--json"],
    { SLACK_BOT_TOKEN: "xoxb-test-token" },
    {
      stdout: partialOut,
      stderr: partialErr,
      readStdin: async () => "원글\n===THREAD===\n첫 답글\n===THREAD===\n둘째 답글",
      apiFn: async () => {
        callNum += 1;
        if (callNum === 1) return { ok: true, ts: "1700.001" };
        if (callNum === 2) return { ok: true, ts: "1700.002" };
        return { ok: false, error: "invalid_blocks" };
      },
    },
  );
  assert.equal(partialCode, 1);
  const partialJson = JSON.parse(partialOut.text());
  assert.equal(partialJson.ok, false);
  assert.equal(partialJson.partial, true);
  assert.equal(partialJson.ts, "1700.001");
  assert.equal(partialJson.failedReplyIndex, 2);
  assert.equal(partialJson.totalReplies, 2);
  assert.match(partialErr.text(), /1700\.001/);
  assert.match(partialErr.text(), /reply 2\/2/);
});

test("config helpers expand backslash home paths, resolve state dir, and reject fractional parsePositiveInt", () => {
  const winHome = "C:\\Users\\demo";
  const fakeHome = path.join(os.tmpdir(), "demo-home");
  assert.equal(expandHome("~\\.aside\\u\\0\\state.db", winHome), path.join(winHome, ".aside\\u\\0\\state.db"));
  assert.equal(defaultStateDir(fakeHome), path.join(fakeHome, ".local", "state", "aside-routines"));
  assert.equal(parsePositiveInt("0.5"), undefined);
  assert.equal(parsePositiveInt("0"), undefined);
  assert.equal(parsePositiveInt("-10"), undefined);
  assert.equal(parsePositiveInt("1500.9"), 1500);
});
