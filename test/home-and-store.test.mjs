import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  MAX_HOME_BLOCKS,
  MAX_SECTION_FIELD_CHARS,
  buildRoutineDetailsModal,
  buildRoutineHistoryModal,
  buildRoutinesHomeView,
  formatScheduleText,
} from "../src/home.mjs";
import { createReceiver } from "../src/receiver.mjs";
import {
  ROUTINE_SQL_QUERIES,
  isOneOffRoutine,
  readRoutineById,
  readRoutineRuns,
  readRoutines,
  readSlackChannelPolicy,
} from "../src/store.mjs";

const PROMPT_CANARY = "SECRET_PROMPT_CANARY_NEVER_EXPOSE_88421";
const CONNECTION_SECRET_CANARY = "SECRET_CONN_TOKEN_NEVER_READ_99112";
const EXTRA_CONFIG_CANARY = "SECRET_HARNESS_PERMISSION_CANARY_77312";
const RUN_TITLE_CANARY = "SECRET_SESSION_TITLE_CANARY_55219";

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

function sqlStr(value) {
  if (value === null || value === undefined) return "NULL";
  if (typeof value === "number") return String(value);
  return `'${String(value).replace(/'/g, "''")}'`;
}

async function createFixtureDb(dir, routineCount = 65, { includeChannelTables = true, requireMention = false, rawPolicyJson } = {}) {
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
        status_code TEXT,
        status_message TEXT,
        created_at INTEGER,
        updated_at INTEGER
      );`,
      `CREATE TABLE channel_policies (
        connection_id TEXT PRIMARY KEY,
        policy_json TEXT,
        updated_at INTEGER
      );`,
    );
  }

  for (let i = 1; i <= routineCount; i += 1) {
    const id = `rt_${String(i).padStart(3, "0")}`;
    const isPaused = i > 55;
    const isOneOff = i > 50 && i <= 55;
    const status = isPaused ? "paused" : "active";
    const rrule = isOneOff ? "RRULE:FREQ=DAILY;COUNT=1" : "RRULE:FREQ=DAILY;BYHOUR=9;BYMINUTE=0";
    const nextRunAt = isPaused ? null : `2026-12-23T09:${String(i % 60).padStart(2, "0")}:00Z`;
    const config = JSON.stringify({
      harnessId: EXTRA_CONFIG_CANARY,
      permissionMode: "auto",
      notificationsEnabled: true,
      model: { modelId: "claude-sonnet", provider: "anthropic", thinkingLevel: "medium" },
    });
    stmts.push(
      `INSERT INTO routines (id, name, status, rrule, next_run_at, prompt, session_config, channel_id, deleted_at) VALUES (` +
      `${sqlStr(id)}, ${sqlStr(`Routine ${String(i).padStart(3, "0")}`)}, ${sqlStr(status)}, ${sqlStr(rrule)}, ` +
      `${sqlStr(nextRunAt)}, ${sqlStr(`${PROMPT_CANARY}_${id}`)}, ${sqlStr(config)}, ${sqlStr("CCHAN0001")}, NULL);`,
    );
  }

  stmts.push(
    `INSERT INTO routines (id, name, status, rrule, next_run_at, prompt, session_config, channel_id, deleted_at) VALUES (` +
    `'rt_completed', 'Completed Routine', 'completed', 'RRULE:FREQ=DAILY;COUNT=1', NULL, '${PROMPT_CANARY}_completed', NULL, 'CCHAN0001', NULL);`,
    `INSERT INTO routines (id, name, status, rrule, next_run_at, prompt, session_config, channel_id, deleted_at) VALUES (` +
    `'rt_deleted', 'Deleted Routine', 'active', 'RRULE:FREQ=DAILY', '2026-12-23T10:00:00Z', '${PROMPT_CANARY}_deleted', NULL, 'CCHAN0001', '2026-12-20T00:00:00Z');`,
    `INSERT INTO sessions (id, routine_id, title, status, created_at, updated_at) VALUES ` +
    `('sess_run_1', 'rt_001', '${RUN_TITLE_CANARY}_1', 'idle', 1766400000, 1766400095),` +
    `('sess_run_2', 'rt_001', '${RUN_TITLE_CANARY}_2', 'errored', 1766313600, 1766313640),` +
    `('sess_run_err_latest', 'rt_002', '${RUN_TITLE_CANARY}_3', 'errored', 1766403000, 1766403020);`,
  );

  if (includeChannelTables) {
    const policyJson = rawPolicyJson !== undefined
      ? rawPolicyJson
      : JSON.stringify({ group: { access: "only_me", requireMention } });
    const secretConfig = JSON.stringify({ botToken: CONNECTION_SECRET_CANARY });
    stmts.push(
      `INSERT INTO channel_connections (id, platform, display_name, config_json, bot_user_id, bot_name, enabled, status, created_at, updated_at) VALUES (` +
      `'conn_slack_1', 'slack', 'Workspace', ${sqlStr(secretConfig)}, 'UBOTTEST1', 'Aside', 1, 'connected', 1766400000, 1766401000);`,
      `INSERT INTO channel_policies (connection_id, policy_json, updated_at) VALUES (` +
      `'conn_slack_1', ${sqlStr(policyJson)}, 1766401000);`,
    );
  }

  await execFixtureSql(dbPath, stmts.join("\n"));
  return dbPath;
}

test("SQL queries never reference prompt, config_json, session title, or list session_config", () => {
  for (const [name, sql] of Object.entries(ROUTINE_SQL_QUERIES)) {
    assert.equal(/\bprompt\b/i.test(sql), false, `query ${name} must not reference prompt`);
    assert.equal(/\bconfig_json\b/i.test(sql), false, `query ${name} must not reference config_json`);
  }
  assert.equal(/\bsession_config\b/i.test(ROUTINE_SQL_QUERIES.list), false);
  assert.equal(/\btitle\b/i.test(ROUTINE_SQL_QUERIES.runs), false);
  assert.equal(/\bbot_name\b/i.test(ROUTINE_SQL_QUERIES.slackChannelPolicy), false);
});

test("store reads 65 routines and Slack channel policy read-only without exposing prompts, extra session_config, or run titles", async () => {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), "aside-routines-store-"));
  try {
    const dbPath = await createFixtureDb(tmpDir, 65, { includeChannelTables: true, requireMention: false });
    const now = new Date("2026-12-22T12:00:00Z");

    const nativeRes = await readRoutines(dbPath, { now, timeZone: "UTC" });
    assert.equal(nativeRes.ok, true);
    assert.equal(nativeRes.routines.length, 65);
    assert.equal(nativeRes.counts.active, 55);
    assert.equal(nativeRes.counts.regular, 50);
    assert.equal(nativeRes.counts.oneOff, 5);
    assert.equal(nativeRes.counts.paused, 10);
    assert.equal(JSON.stringify(nativeRes).includes(PROMPT_CANARY), false);
    assert.equal(JSON.stringify(nativeRes).includes(EXTRA_CONFIG_CANARY), false);
    assert.equal("prompt" in nativeRes.routines[0], false);
    assert.equal(nativeRes.routines[0].sessionConfig, null);

    let sqliteCliAvailable = false;
    try {
      execFileSync("sqlite3", ["--version"], { stdio: "ignore" });
      sqliteCliAvailable = true;
    } catch {}
    if (sqliteCliAvailable) {
      const cliRes = await readRoutines(dbPath, { now, timeZone: "UTC", forceCli: true });
      assert.equal(cliRes.ok, true);
      assert.equal(cliRes.routines.length, 65);
      assert.equal(JSON.stringify(cliRes).includes(PROMPT_CANARY), false);
      assert.equal(JSON.stringify(cliRes).includes(EXTRA_CONFIG_CANARY), false);
    }

    const detail = await readRoutineById("rt_001", dbPath);
    assert.equal(detail?.id, "rt_001");
    assert.equal(detail?.runCount, 2);
    assert.equal(JSON.stringify(detail).includes(PROMPT_CANARY), false);
    assert.equal(JSON.stringify(detail).includes(EXTRA_CONFIG_CANARY), false);
    assert.deepEqual(detail?.sessionConfig, {
      model: { modelId: "claude-sonnet", provider: "anthropic", thinkingLevel: "medium" },
    });

    const runs = await readRoutineRuns("rt_001", dbPath);
    assert.equal(runs.length, 2);
    assert.equal(runs[0].id, "sess_run_1");
    assert.equal(runs[1].status, "errored");
    assert.equal("title" in runs[0], false);
    assert.equal(JSON.stringify(runs).includes(RUN_TITLE_CANARY), false);

    const policy = await readSlackChannelPolicy(dbPath);
    assert.equal(policy?.botUserId, "UBOTTEST1");
    assert.equal(policy?.status, "connected");
    assert.equal(policy?.requireMention, false);
    assert.equal("connectionId" in policy, false);
    assert.equal("botName" in policy, false);
    assert.equal(JSON.stringify(policy).includes(CONNECTION_SECRET_CANARY), false);

    const numDir = mkdtempSync(path.join(os.tmpdir(), "aside-routines-polnum-"));
    const badJsonDir = mkdtempSync(path.join(os.tmpdir(), "aside-routines-polbad-"));
    const noTablesDir = mkdtempSync(path.join(os.tmpdir(), "aside-routines-notables-"));
    try {
      const numDb = await createFixtureDb(numDir, 1, { rawPolicyJson: '{"group":{"requireMention":0}}' });
      assert.equal((await readSlackChannelPolicy(numDb))?.requireMention, false);

      const badJsonDb = await createFixtureDb(badJsonDir, 1, { rawPolicyJson: "{malformed-json" });
      assert.equal((await readSlackChannelPolicy(badJsonDb))?.requireMention, true);

      const minimalDb = await createFixtureDb(noTablesDir, 2, { includeChannelTables: false });
      assert.equal(await readSlackChannelPolicy(minimalDb), null);
    } finally {
      rmSync(numDir, { recursive: true, force: true });
      rmSync(badJsonDir, { recursive: true, force: true });
      rmSync(noTablesDir, { recursive: true, force: true });
    }
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("W11 & P1-6: RRULE DAILY+BYDAY, multi-time MONTHLY, COUNT=1+EXDATE, detail field 2000-char cap, and DB error distinction", async () => {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), "aside-routines-w11-"));
  try {
    const dbPath = await createFixtureDb(tmpDir, 3);
    const now = new Date("2026-12-22T12:00:00Z");

    const completedRoutine = await readRoutineById("rt_completed", dbPath);
    assert.equal(completedRoutine?.status, "completed");
    const enCompleted = buildRoutineDetailsModal(completedRoutine, { locale: "en", now, timeZone: "UTC" });
    const koCompleted = buildRoutineDetailsModal(completedRoutine, { locale: "ko", now, timeZone: "UTC" });
    assert.match(JSON.stringify(enCompleted), /Completed/);
    assert.equal(JSON.stringify(enCompleted).includes("*Status*\\nActive"), false);
    assert.match(JSON.stringify(koCompleted), /완료/);
    assert.equal(JSON.stringify(koCompleted).includes("*상태*\\n활성"), false);

    const payload = await readRoutines(dbPath, { now, timeZone: "UTC" });
    const enHome = buildRoutinesHomeView(payload, { locale: "en", now, timeZone: "UTC" });
    const koHome = buildRoutinesHomeView(payload, { locale: "ko", now, timeZone: "UTC" });
    assert.match(JSON.stringify(enHome), /Last run failed/);
    assert.match(JSON.stringify(koHome), /최근 실행 실패/);

    const runs = await readRoutineRuns("rt_001", dbPath);
    const enHistory = buildRoutineHistoryModal(completedRoutine, runs, { locale: "en", timeZone: "UTC" });
    const koHistory = buildRoutineHistoryModal(completedRoutine, runs, { locale: "ko", timeZone: "UTC" });
    assert.match(JSON.stringify(enHistory), /Failed/);
    assert.equal(JSON.stringify(enHistory).includes("Errored"), false);
    assert.match(JSON.stringify(koHistory), /실패/);
    assert.equal(JSON.stringify(koHistory).includes("errored"), false);

    const dailyWeekdays = {
      id: "rt_daily_wd",
      name: "Weekday check",
      status: "active",
      rrule: "RRULE:FREQ=DAILY;BYDAY=MO,TU,WE,TH,FR;BYHOUR=9;BYMINUTE=0",
      nextRunAt: "2026-12-23T09:00:00Z",
    };
    assert.equal(formatScheduleText(dailyWeekdays, "en", "UTC"), "Every weekday 09:00");
    assert.equal(formatScheduleText(dailyWeekdays, "ko", "UTC"), "평일 09:00");

    const monthlyMultiTime = {
      id: "rt_monthly",
      name: "Monthly billing",
      status: "active",
      rrule: "RRULE:FREQ=MONTHLY;BYMONTHDAY=8;BYHOUR=10;BYMINUTE=0,30",
      nextRunAt: "2027-01-08T10:00:00Z",
    };
    assert.equal(formatScheduleText(monthlyMultiTime, "en", "UTC"), "Every month on day 8 10:00, 10:30");
    assert.equal(formatScheduleText(monthlyMultiTime, "ko", "UTC"), "매달 8일 10:00, 10:30");

    const countWithExdate = {
      id: "rt_exdate",
      name: "One-off with exdate",
      status: "active",
      rrule: "RRULE:FREQ=DAILY;COUNT=1\nEXDATE:20261224T090000Z",
    };
    assert.equal(isOneOffRoutine(countWithExdate), true);
    assert.equal(formatScheduleText(countWithExdate, "en", "UTC"), "Once");
    assert.equal(formatScheduleText(countWithExdate, "ko", "UTC"), "1회");

    const hugeHours = Array.from({ length: 24 }, (_, i) => i).join(",");
    const hugeMinutes = Array.from({ length: 12 }, (_, i) => i * 5).join(",");
    const hugeScheduleItem = {
      id: "rt_huge",
      name: "Frequent",
      status: "active",
      rrule: `RRULE:FREQ=DAILY;BYHOUR=${hugeHours};BYMINUTE=${hugeMinutes}`,
      nextRunAt: "2026-12-23T00:00:00Z",
    };
    const hugeModal = buildRoutineDetailsModal(hugeScheduleItem, { locale: "en", now, timeZone: "UTC" });
    for (const field of hugeModal.blocks[0].fields) {
      assert.ok(field.text.length <= MAX_SECTION_FIELD_CHARS, `field exceeded 2000 chars: ${field.text.length}`);
    }

    const untilItem = {
      id: "rt_until",
      name: "매일 1회 점검",
      status: "active",
      rrule: "FREQ=DAILY;UNTIL=20300101T000000Z;BYHOUR=10;BYMINUTE=0,30",
      nextRunAt: "2026-12-23T09:00:00.000Z",
    };
    assert.equal(isOneOffRoutine(untilItem), false);
    assert.equal(isOneOffRoutine({ name: "1회 체크", rrule: "FREQ=DAILY;BYHOUR=9" }), false);
    assert.equal(isOneOffRoutine({ name: "One shot", rrule: "FREQ=DAILY;COUNT=1" }), true);

    const koUntilSchedule = formatScheduleText(untilItem, "ko", "Asia/Seoul");
    assert.match(koUntilSchedule, /10:00, 10:30/);
    assert.match(koUntilSchedule, /2030-01-01까지/);
    assert.match(koUntilSchedule, /\([^)]*(?:Berlin|UTC\+01:00)[^)]*\)/);

    const enUntilSchedule = formatScheduleText(untilItem, "en", "Asia/Seoul");
    assert.match(enUntilSchedule, /10:00, 10:30/);
    assert.match(enUntilSchedule, /until 2030-01-01/);
    assert.match(enUntilSchedule, /\([^)]*(?:Berlin|UTC\+01:00)[^)]*\)/);

    const tzidItem = {
      id: "rt_tzid",
      name: "Berlin Morning",
      status: "active",
      rrule: "DTSTART;TZID=Europe/Berlin:20261222T100000\nRRULE:FREQ=DAILY;BYHOUR=10;BYMINUTE=0",
      nextRunAt: "2026-12-23T09:00:00.000Z",
    };
    assert.equal(formatScheduleText(tzidItem, "en", "Asia/Seoul"), "Every day 10:00 (Europe/Berlin)");
    assert.equal(formatScheduleText(tzidItem, "en", "Europe/Berlin"), "Every day 10:00");

    const missingDbPath = path.join(tmpDir, "secret-missing-dir", "state.db");
    await assert.rejects(() => readRoutineById("rt_001", missingDbPath), (err) => {
      assert.equal(err.code, "db_not_found");
      assert.equal(err.message.includes("secret-missing-dir"), false);
      return true;
    });
    await assert.rejects(() => readRoutineRuns("rt_001", missingDbPath), (err) => {
      assert.equal(err.code, "db_not_found");
      assert.equal(err.message.includes("secret-missing-dir"), false);
      return true;
    });
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("App Home paginates 65 routines 1:1 within Slack 100-block limit and supports homeBlocks/resolveChannel extensions", async () => {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), "aside-routines-home-"));
  try {
    const dbPath = await createFixtureDb(tmpDir, 65);
    const now = new Date("2026-12-22T12:00:00Z");
    const payload = await readRoutines(dbPath, { now, timeZone: "UTC" });

    const seenIds = [];
    for (let page = 1; page <= 4; page += 1) {
      const view = buildRoutinesHomeView(payload, { locale: "en", now, timeZone: "UTC", page, pageSize: 20 });
      assert.equal(view.type, "home");
      assert.ok(view.blocks.length <= MAX_HOME_BLOCKS, `page ${page} exceeded 100 blocks (${view.blocks.length})`);
      assert.equal(JSON.stringify(view).includes(PROMPT_CANARY), false);
      const rowIds = view.blocks
        .filter((b) => String(b.block_id || "").startsWith("routine_row_"))
        .map((b) => b.block_id.replace("routine_row_", ""));
      seenIds.push(...rowIds);
      const actions = view.blocks.find((b) => b.block_id === "routines_home_actions");
      const actionIds = actions.elements.map((el) => el.action_id);
      if (page === 1) {
        assert.equal(actionIds.includes("routines_page_prev"), false);
        assert.equal(actionIds.includes("routines_page_next"), true);
      } else if (page === 4) {
        assert.equal(actionIds.includes("routines_page_prev"), true);
        assert.equal(actionIds.includes("routines_page_next"), false);
      } else {
        assert.equal(actionIds.includes("routines_page_prev"), true);
        assert.equal(actionIds.includes("routines_page_next"), true);
      }
    }

    assert.equal(seenIds.length, 65);
    assert.equal(new Set(seenIds).size, 65);

    const overflowExtras = Array.from({ length: 120 }, (_, i) => ({
      type: "context",
      elements: [{ type: "mrkdwn", text: `extra-${i}` }],
    }));
    const boundedView = buildRoutinesHomeView(payload, {
      locale: "en",
      now,
      timeZone: "UTC",
      page: 1,
      pageSize: 20,
      extraBlocks: overflowExtras,
      resolveChannel: (routine) => (routine.id === "rt_001" ? "CCUSTOM01" : routine.channelId),
    });
    assert.equal(boundedView.blocks.length <= MAX_HOME_BLOCKS, true);
    assert.equal(boundedView.blocks.at(-1).block_id, "routines_home_actions");
    assert.match(JSON.stringify(boundedView), /<#CCUSTOM01>/);

    const detail = await readRoutineById("rt_001", dbPath);
    const detailWithExtra = { ...detail, prompt: PROMPT_CANARY };
    const detailModal = buildRoutineDetailsModal(detailWithExtra, { locale: "en", now, timeZone: "UTC" });
    const detailJson = JSON.stringify(detailModal);
    assert.equal(detailJson.includes(PROMPT_CANARY), false);
    assert.match(detailJson, /claude-sonnet/);
    assert.match(detailJson, /Read-only/);

    const runs = await readRoutineRuns("rt_001", dbPath);
    const historyModal = buildRoutineHistoryModal(detail, runs, { locale: "en", timeZone: "UTC" });
    const historyJson = JSON.stringify(historyModal);
    assert.equal(historyJson.includes(PROMPT_CANARY), false);
    assert.match(historyJson, /Completed/);
    assert.match(historyJson, /Failed/);
    assert.match(historyJson, /1m 35s/);
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("missing DB hides local filesystem path from store errors and App Home/modal UI", async () => {
  const secretPath = "/tmp/private-machine-dir/secret-sub/state.db";
  const result = await readRoutines(secretPath);
  assert.equal(result.ok, false);
  assert.equal(result.code, "db_not_found");
  assert.equal(result.message.includes("private-machine-dir"), false);
  assert.equal(result.message.includes("secret-sub"), false);
  assert.equal(result.message.includes(secretPath), false);

  const enView = buildRoutinesHomeView(result, { locale: "en" });
  const koView = buildRoutinesHomeView(result, { locale: "ko" });
  assert.equal(JSON.stringify(enView).includes("private-machine-dir"), false);
  assert.equal(JSON.stringify(koView).includes("private-machine-dir"), false);

  const modalCalls = [];
  const brokenRx = createReceiver(
    { botToken: "xoxb-test-token", appToken: "xapp-test-token", userToken: "xoxp-test-token", ownerId: "UOWNER001", stateDbPath: secretPath, stateDir: "", locale: "en" },
    {
      apiFn: async (method, token, body) => {
        modalCalls.push({ method, token, body });
        return { ok: true };
      },
      logFn: () => {},
    },
  );
  await brokenRx.handleBlockActions({
    type: "block_actions",
    user: { id: "UOWNER001" },
    trigger_id: "trig_broken_1",
    actions: [{ action_id: "routine_menu", selected_option: { value: "details:rt_001" } }],
  });
  assert.equal(modalCalls[0].method, "views.open");
  assert.match(JSON.stringify(modalCalls[0].body.view), /database is not available/);
  assert.equal(JSON.stringify(modalCalls[0].body.view).includes("Routine not found"), false);
  assert.equal(JSON.stringify(modalCalls[0].body.view).includes("private-machine-dir"), false);
});

test("receiver handles App Home open, pagination, modals, and enforces owner check on direct publishHome", async () => {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), "aside-routines-rx-home-"));
  try {
    const dbPath = await createFixtureDb(tmpDir, 25);
    const calls = [];
    const receiver = createReceiver(
      { botToken: "xoxb-test-token", appToken: "xapp-test-token", userToken: "xoxp-test-token", ownerId: "UOWNER001", stateDbPath: dbPath, stateDir: "", locale: "en", timeZone: "UTC" },
      {
        nowFn: () => new Date("2026-12-22T12:00:00Z"),
        apiFn: async (method, token, body) => {
          calls.push({ method, token, body });
          return { ok: true };
        },
        homeBlocks: () => [{ type: "context", block_id: "custom_footer_note", elements: [{ type: "mrkdwn", text: "Custom note" }] }],
        resolveChannel: () => "#ops-custom",
        logFn: () => {},
      },
    );

    const nonOwnerDirect = await receiver.publishHome("UOTHER999", 1);
    assert.equal(nonOwnerDirect.ok, false);
    assert.equal(nonOwnerDirect.ignored, true);
    assert.equal(nonOwnerDirect.reason, "unauthorized");
    assert.equal(calls.length, 0);

    const opened = await receiver.handleEnvelope({
      type: "events_api",
      payload: { event: { type: "app_home_opened", tab: "home", user: "UOWNER001" } },
    });
    assert.equal(opened.ok, true);
    assert.equal(calls[0].method, "views.publish");
    const homeBlocks = calls[0].body.view.blocks;
    assert.match(JSON.stringify(homeBlocks), /Page 1\/2/);
    assert.match(JSON.stringify(homeBlocks), /#ops-custom/);
    const customIdx = homeBlocks.findIndex((b) => b.block_id === "custom_footer_note");
    const footerIdx = homeBlocks.findIndex((b) => b.block_id === "routines_home_footer");
    assert.ok(customIdx >= 0 && customIdx < footerIdx);

    const next = await receiver.handleBlockActions({
      type: "block_actions",
      user: { id: "UOWNER001" },
      actions: [{ action_id: "routines_page_next", value: "2" }],
    });
    assert.equal(next.ok, true);
    assert.match(JSON.stringify(calls[1].body.view), /Page 2\/2/);

    const modal = await receiver.handleBlockActions({
      type: "block_actions",
      user: { id: "UOWNER001" },
      trigger_id: "trig_modal_1",
      actions: [{ action_id: "routine_menu", selected_option: { value: "details:rt_001" } }],
    });
    assert.equal(modal.ok, true);
    assert.equal(calls[2].method, "views.open");
    assert.equal(JSON.stringify(calls[2].body.view).includes(PROMPT_CANARY), false);
    assert.match(JSON.stringify(calls[2].body.view), /#ops-custom/);
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("App Home unified list, monthly BYDAY/negative BYMONTHDAY, EN/KO vocabulary, Aside DM link, resolveName, and internal filtering", async () => {
  const now = new Date("2026-12-23T08:00:00Z");

  assert.equal(
    formatScheduleText({ rrule: "RRULE:FREQ=MONTHLY;BYDAY=1MO;BYHOUR=9;BYMINUTE=0" }, "en", "UTC", now),
    "Every month on the first Monday 09:00",
  );
  assert.equal(
    formatScheduleText({ rrule: "RRULE:FREQ=MONTHLY;BYDAY=1MO;BYHOUR=9;BYMINUTE=0" }, "ko", "UTC", now),
    "매달 첫째 월요일 09:00",
  );
  assert.equal(
    formatScheduleText({ rrule: "RRULE:FREQ=MONTHLY;BYMONTHDAY=-2;BYHOUR=9;BYMINUTE=0" }, "en", "UTC", now),
    "",
  );
  assert.equal(
    formatScheduleText({ rrule: "RRULE:FREQ=MONTHLY;BYMONTHDAY=-2;BYHOUR=9;BYMINUTE=0" }, "ko", "UTC", now),
    "",
  );

  const oneOffDtstart = {
    id: "rt_once_dt",
    name: "Card Check · #ops · 1회",
    status: "paused",
    rrule: "DTSTART;TZID=UTC:20261226T110000\nRRULE:FREQ=DAILY;COUNT=1",
    nextRunAt: null,
    runCount: 0,
  };
  assert.equal(formatScheduleText(oneOffDtstart, "en", "UTC", now), "Dec 26 11:00");
  assert.equal(formatScheduleText(oneOffDtstart, "ko", "UTC", now), "12/26(토) 11:00");

  const payload = {
    ok: true,
    measuredAt: "09:00",
    routines: [
      {
        id: "rt_daily",
        name: "Daily Sync · #ops · 10:00",
        status: "active",
        rrule: "RRULE:FREQ=DAILY;BYHOUR=10;BYMINUTE=0",
        nextRunAt: "2026-12-23T10:00:00Z",
        runCount: 340,
        lastRunAt: "2026-12-22T10:00:00Z",
        lastRunStatus: "errored",
      },
      {
        id: "rt_multi",
        name: "Multi Check",
        status: "active",
        rrule: "RRULE:FREQ=DAILY;BYHOUR=3,13,22;BYMINUTE=0",
        nextRunAt: "2026-12-23T13:00:00Z",
        runCount: 0,
      },
      {
        id: "rt_once_active",
        name: "Launch Review",
        status: "active",
        rrule: "DTSTART:20261226T110000Z\nRRULE:FREQ=DAILY;COUNT=1",
        nextRunAt: "2026-12-26T11:00:00Z",
        runCount: 0,
      },
      oneOffDtstart,
    ],
  };

  const resolveName = (r) => String(r.name || "").split(" · ")[0];
  const enHome = buildRoutinesHomeView(payload, {
    locale: "en",
    now,
    timeZone: "UTC",
    resolveName,
    asideLink: "slack://user?team=TTEAM0001&id=UBOTASIDE1",
  });
  const enJson = JSON.stringify(enHome);
  assert.equal(enJson.includes("Recurring"), false);
  assert.equal(enJson.includes("One-off"), false);
  assert.match(enJson, /\*Daily Sync\*\\nEvery day 10:00 · Next today · Last run failed/);
  assert.match(enJson, /\*Multi Check\*\\nEvery day 03:00, 13:00, 22:00 · Next today 13:00/);
  assert.match(enJson, /\*Launch Review\*\\nDec 26 11:00/);
  assert.match(enJson, /\*Card Check\*\\nDec 26 11:00 · Paused/);
  const enActions = enHome.blocks.find((b) => b.block_id === "routines_home_actions");
  const enOpenAside = enActions.elements.find((e) => e.action_id === "routines_open_aside");
  assert.equal(enOpenAside?.text?.text, "Open Aside");
  assert.equal(enOpenAside?.url, "slack://user?team=TTEAM0001&id=UBOTASIDE1");

  const koHome = buildRoutinesHomeView(payload, {
    locale: "ko",
    now,
    timeZone: "UTC",
    resolveName,
    asideLink: "javascript:alert(1)",
  });
  const koJson = JSON.stringify(koHome);
  assert.match(koJson, /\*Daily Sync\*\\n매일 10:00 · 다음은 오늘 · 최근 실행 실패/);
  assert.match(koJson, /\*Launch Review\*\\n12\/26\(토\) 11:00/);
  assert.match(koJson, /\*Card Check\*\\n12\/26\(토\) 11:00 · 일시 정지됨/);
  assert.match(koJson, /세부사항/);
  assert.match(koJson, /새로 고침/);
  assert.equal(koJson.includes("javascript:"), false);
  assert.equal(koJson.includes("routines_open_aside"), false);

  const enDetail = buildRoutineDetailsModal(payload.routines[0], {
    locale: "en",
    now,
    timeZone: "UTC",
    resolveName,
  });
  const enDetailJson = JSON.stringify(enDetail);
  assert.equal(enDetail.title.text, "Daily Sync");
  assert.match(enDetailJson, /\*Last run\*\\nDec 22, 10:00 · Failed/);
  assert.match(enDetailJson, /Read-only · Edit or pause in Aside/);

  const koDetail = buildRoutineDetailsModal(payload.routines[0], {
    locale: "ko",
    now,
    timeZone: "UTC",
    resolveName,
  });
  const koDetailJson = JSON.stringify(koDetail);
  assert.match(koDetailJson, /\*다음 실행\*\\n오늘 10:00/);
  assert.equal(koDetailJson.includes("다음 오늘"), false);
  assert.match(koDetailJson, /편집과 일시 정지는 Aside에서 합니다/);

  const oneOffModal = buildRoutineDetailsModal(payload.routines[2], { locale: "en", now, timeZone: "UTC" });
  const oneOffModalJson = JSON.stringify(oneOffModal);
  assert.equal(oneOffModalJson.includes("*Next run*"), false);
  assert.match(oneOffModalJson, /\*Last run\*\\nNot run yet/);

  const pausedModal = buildRoutineDetailsModal(
    { id: "rt_p", name: "Paused Daily", status: "paused", rrule: "RRULE:FREQ=DAILY;BYHOUR=9;BYMINUTE=0", nextRunAt: null, runCount: 0 },
    { locale: "ko", now, timeZone: "UTC" },
  );
  assert.match(JSON.stringify(pausedModal), /\*상태\*\\n일시 정지됨/);
  assert.match(JSON.stringify(pausedModal), /\*다음 실행\*\\n예정 없음/);
  assert.match(JSON.stringify(pausedModal), /\*최근 실행\*\\n아직 실행 안 함/);

  const koHistory = buildRoutineHistoryModal(
    payload.routines[0],
    [
      { id: "r1", status: "aborted", createdAt: 1766400000, updatedAt: 1766400020 },
      { id: "r2", status: "suspended", createdAt: 1766390000, updatedAt: 1766390010 },
      { id: "r3", status: "idle", createdAt: 1766380000, updatedAt: 1766380060 },
    ],
    { locale: "ko", timeZone: "UTC", resolveName },
  );
  const koHistoryJson = JSON.stringify(koHistory);
  assert.match(koHistoryJson, /중단됨/);
  assert.match(koHistoryJson, /확인 필요/);
  assert.match(koHistoryJson, /완료됨/);
  assert.match(koHistoryJson, /최근 3회 \(총 340회\)/);

  const enEmptyHistory = buildRoutineHistoryModal(payload.routines[1], [], { locale: "en", timeZone: "UTC" });
  assert.match(JSON.stringify(enEmptyHistory), /after this routine runs\./);

  const tmpDir = mkdtempSync(path.join(os.tmpdir(), "aside-routines-internal-"));
  try {
    const dbPath = path.join(tmpDir, "state.db");
    await execFixtureSql(
      dbPath,
      `CREATE TABLE routines (id TEXT PRIMARY KEY, type TEXT, name TEXT NOT NULL, status TEXT NOT NULL, rrule TEXT, next_run_at TEXT, session_config TEXT, channel_id TEXT, deleted_at TEXT);
       CREATE TABLE sessions (id TEXT PRIMARY KEY, routine_id TEXT, status TEXT, created_at INTEGER, updated_at INTEGER);
       INSERT INTO routines VALUES ('rt_vis', 'standalone', 'Visible', 'active', 'RRULE:FREQ=DAILY;BYHOUR=9;BYMINUTE=0', '2026-12-23T09:00:00Z', NULL, NULL, NULL);
       INSERT INTO routines VALUES ('rt_int', 'internal', 'Internal', 'active', 'RRULE:FREQ=DAILY;BYHOUR=9;BYMINUTE=0', '2026-12-23T09:00:00Z', NULL, NULL, NULL);`,
    );
    const res = await readRoutines(dbPath, { now, timeZone: "UTC" });
    assert.equal(res.ok, true);
    assert.deepEqual(res.routines.map((r) => r.id), ["rt_vis"]);
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});
