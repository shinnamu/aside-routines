import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { buildCollapsedMessage } from "../src/blocks.mjs";
import { buildSelectionInstruction, createClickStore, deliverSelection } from "../src/deliver.mjs";
import { createReceiver } from "../src/receiver.mjs";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

function makeChoicePayload({
  user = "UOWNER001",
  teamId = "TTEAM0001",
  channel = "CCHAN0001",
  isMpim = false,
  isIm = false,
  ts = "1700000001.000100",
  threadTs,
  actionId = "choice_1",
  actionTs = "1700000010.000200",
  triggerId = "trig_001",
  label = "5개 주문",
  value = "5개 주문",
  includeMention = true,
  customButtons,
} = {}) {
  const buttons = customButtons || [
    { type: "button", action_id: "choice_1", text: { type: "plain_text", text: "5개 주문" }, value: "5개 주문" },
    { type: "button", action_id: "choice_2", text: { type: "plain_text", text: "보류" }, value: "보류" },
  ];
  const blocks = [
    { type: "markdown", block_id: "orig_body_1", text: "재고가 2개 남았습니다. 오늘 발주할까요?\n\n1. 5개 주문\n2. 보류\n\nWaiting on owner." },
    {
      type: "actions",
      block_id: "choices",
      elements: buttons,
    },
  ];
  if (includeMention) {
    blocks.push({
      type: "context",
      block_id: "mention",
      elements: [{ type: "mrkdwn", text: "<@UOWNER001> 결정 필요" }],
    });
  }
  return {
    type: "block_actions",
    team: { id: teamId },
    user: { id: user, team_id: teamId },
    trigger_id: triggerId,
    channel: { id: channel, ...(isMpim ? { is_mpim: true } : {}), ...(isIm ? { is_im: true } : {}) },
    message: {
      ts,
      ...(threadTs ? { thread_ts: threadTs } : {}),
      text: "<@UOWNER001> 재고가 2개 남았습니다. 오늘 발주할까요?\n\nWaiting on owner.",
      blocks,
    },
    actions: [
      {
        action_id: actionId,
        action_ts: actionTs,
        text: { type: "plain_text", text: label },
        value,
      },
    ],
  };
}

test("fail-closed when SLACK_OWNER_ID or SLACK_USER_TOKEN is unset or malformed", async () => {
  const apiCalls = [];
  let delivered = 0;
  const receiver = createReceiver(
    { botToken: "xoxb-test-token", appToken: "xapp-test-token", userToken: "xoxp-test-token", ownerId: "", stateDbPath: "", stateDir: "" },
    {
      apiFn: async (method, token, body) => {
        apiCalls.push({ method, token, body });
        return { ok: true };
      },
      deliverFn: async () => {
        delivered += 1;
        return { ok: true, status: "posted", via: "user_token_reply" };
      },
      logFn: () => {},
    },
  );

  const clickRes = await receiver.handleBlockActions(makeChoicePayload());
  assert.equal(clickRes.ignored, true);
  assert.equal(clickRes.reason, "unauthorized");

  const homeRes = await receiver.handleHomeOpened({ type: "app_home_opened", tab: "home", user: "UOWNER001" });
  assert.equal(homeRes.ignored, true);
  assert.equal(homeRes.reason, "unauthorized");

  assert.equal(delivered, 0);
  assert.equal(apiCalls.length, 0);
  assert.throws(() => receiver.start(), /SLACK_OWNER_ID is required/);

  const badOwnerRx = createReceiver(
    { botToken: "xoxb-test-token", appToken: "xapp-test-token", userToken: "xoxp-test-token", ownerId: "bad-id", stateDbPath: "", stateDir: "" },
    { logFn: () => {} },
  );
  assert.throws(() => badOwnerRx.start(), /SLACK_OWNER_ID has invalid format/);

  const missingUserTokenRx = createReceiver(
    { botToken: "xoxb-test-token", appToken: "xapp-test-token", userToken: "", ownerId: "UOWNER001", stateDbPath: "", stateDir: "" },
    { logFn: () => {} },
  );
  assert.throws(() => missingUserTokenRx.start(), /SLACK_USER_TOKEN is required/);
});

test("non-owner, wrong team, DM, and group DM (is_mpim/is_im) clicks are rejected with zero side effects", async () => {
  const apiCalls = [];
  let delivered = 0;
  const receiver = createReceiver(
    { botToken: "xoxb-test-token", appToken: "xapp-test-token", userToken: "xoxp-test-token", ownerId: "UOWNER001", stateDbPath: "", stateDir: "" },
    {
      apiFn: async (method, token, body) => {
        if (method === "auth.test") {
          if (token === "xoxb-test-token") return { ok: true, team_id: "TTEAM0001", user_id: "UBOT0001" };
          return { ok: true, team_id: "TTEAM0001", user_id: "UOWNER001" };
        }
        apiCalls.push({ method, token, body });
        return { ok: true };
      },
      deliverFn: async () => {
        delivered += 1;
        return { ok: true, status: "posted", via: "user_token_reply" };
      },
      logFn: () => {},
    },
  );

  const authRes = await receiver.verifyAuth();
  assert.equal(authRes.ok, true);
  assert.equal(authRes.teamId, "TTEAM0001");

  const nonOwner = await receiver.handleBlockActions(makeChoicePayload({ user: "UOTHER999" }));
  assert.equal(nonOwner.ignored, true);
  assert.equal(nonOwner.reason, "unauthorized");

  const wrongTeamClick = await receiver.handleBlockActions(makeChoicePayload({ teamId: "TOTHER999" }));
  assert.equal(wrongTeamClick.ignored, true);
  assert.equal(wrongTeamClick.reason, "team_mismatch");

  const wrongTeamHome = await receiver.handleEnvelope({
    type: "events_api",
    payload: { team_id: "TOTHER999", event: { type: "app_home_opened", tab: "home", user: "UOWNER001" } },
  });
  assert.equal(wrongTeamHome.ignored, true);
  assert.equal(wrongTeamHome.reason, "team_mismatch");

  const dmClick = await receiver.handleBlockActions(makeChoicePayload({ channel: "DTEST001" }));
  assert.equal(dmClick.ignored, true);
  assert.equal(dmClick.reason, "unsupported_channel");

  const groupDmClick = await receiver.handleBlockActions(makeChoicePayload({ channel: "GCHAN0001", isMpim: true }));
  assert.equal(groupDmClick.ignored, true);
  assert.equal(groupDmClick.reason, "unsupported_channel");

  const isImClick = await receiver.handleBlockActions(makeChoicePayload({ channel: "CCHAN0001", isIm: true }));
  assert.equal(isImClick.ignored, true);
  assert.equal(isImClick.reason, "unsupported_channel");

  assert.equal(delivered, 0);
  assert.equal(apiCalls.length, 0);
});

test("single-path click posts exactly 1 user-token reply to same thread_ts, collapses cleanly, and keeps default logs minimal", async () => {
  const apiCalls = [];
  const logs = [];
  const receiver = createReceiver(
    {
      botToken: "xoxb-test-token",
      appToken: "xapp-test-token",
      userToken: "xoxp-test-token",
      ownerId: "UOWNER001",
      stateDbPath: "",
      stateDir: "",
    },
    {
      nowFn: () => new Date(121000),
      readChannelPolicyFn: async () => ({ requireMention: false, botUserId: "UBOTASIDE1" }),
      apiFn: async (method, token, body) => {
        apiCalls.push({ method, token, body });
        if (method === "chat.postMessage") return { ok: true, ts: "1700000011.000100" };
        return { ok: true };
      },
      logFn: (ev, detail) => logs.push(`${ev} ${detail || ""}`),
    },
  );

  const res = await receiver.handleBlockActions(makeChoicePayload({ actionTs: "119.80" }));
  assert.equal(res.ok, true);
  assert.equal(res.delivery.status, "posted");
  assert.equal(res.delivery.via, "user_token_reply");

  const replyCalls = apiCalls.filter((c) => c.method === "chat.postMessage");
  const updateCalls = apiCalls.filter((c) => c.method === "chat.update");
  assert.equal(replyCalls.length, 1);
  assert.equal(updateCalls.length, 1);
  assert.equal(replyCalls[0].token, "xoxp-test-token");
  assert.equal(replyCalls[0].body.channel, "CCHAN0001");
  assert.equal(replyCalls[0].body.thread_ts, "1700000001.000100");
  assert.equal(replyCalls[0].body.text, '[button] Selected "5개 주문"');

  const updatedBlocks = updateCalls[0].body.blocks;
  assert.equal(updatedBlocks.some((b) => b.type === "actions"), false);
  assert.equal(updatedBlocks.some((b) => b.block_id === "mention"), false);
  assert.equal(updatedBlocks[0].type, "markdown");
  assert.equal("block_id" in updatedBlocks[0], false);
  assert.match(updatedBlocks[0].text, /재고가 2개 남았습니다/);
  assert.equal(updatedBlocks[0].text.includes("Waiting on"), false);
  const recordBlock = updatedBlocks[updatedBlocks.length - 1];
  assert.equal(recordBlock.type, "context");
  assert.equal(recordBlock.block_id, "selection_record");
  assert.equal(recordBlock.elements[0].text, 'Selected "5개 주문" · <!date^119^{time}|00:01 UTC>');
  assert.match(updateCalls[0].body.text, /Selected "5개 주문" · 00:01 UTC$/);
  assert.equal(updateCalls[0].body.text.includes("Waiting on"), false);

  const combinedLogs = logs.join("\n");
  assert.equal(combinedLogs.includes("5개 주문"), false);
  assert.equal(combinedLogs.includes("UOWNER001"), false);
});

test("W7: collapsed message preserves non-temp mentions, drops empty section/rich_text waiting blocks, and removes old block_id", () => {
  const noTempMention = buildCollapsedMessage(
    {
      text: "<@UOTHER99> 본문입니다.",
      blocks: [
        { type: "section", block_id: "s1", text: { type: "mrkdwn", text: "<@UOTHER99> 본문입니다." } },
        { type: "section", block_id: "s2", text: { type: "mrkdwn", text: "Waiting on A.B." } },
        {
          type: "rich_text",
          block_id: "rt1",
          elements: [
            { type: "rich_text_section", elements: [{ type: "text", text: "상세 본문" }] },
            { type: "rich_text_section", elements: [{ type: "text", text: "Waiting on owner." }] },
          ],
        },
        {
          type: "actions",
          block_id: "choices",
          elements: [{ type: "button", action_id: "choice_1", text: { type: "plain_text", text: "확인" }, value: "확인" }],
        },
      ],
    },
    { label: "확인", now: new Date("2026-12-22T14:32:00Z"), delivery: { status: "not_sent" } },
  );

  assert.match(noTempMention.text, /^<@UOTHER99> 본문입니다\.\nSelected "확인" · 14:32 UTC · Not posted to thread$/);
  const contentBlocks = noTempMention.blocks.slice(0, -1);
  assert.equal(contentBlocks.length, 2);
  assert.equal(contentBlocks.some((b) => b.type === "section" && b.text?.text === ""), false);
  assert.equal(contentBlocks.some((b) => "block_id" in b), false);
  assert.equal(JSON.stringify(contentBlocks).includes("Waiting on"), false);
});

test("B1 & P0-4: concurrent receivers execute once, prune recovery labels after collapse, reject empty clicks.json, handle stale admitted safely, and verify lock ownership", async () => {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), "aside-routines-b1-"));
  try {
    let clockMs = 1700000000000;
    let deliveryCalls = 0;
    const makeRx = () => createReceiver(
      { botToken: "xoxb-test-token", appToken: "xapp-test-token", userToken: "xoxp-test-token", ownerId: "UOWNER001", stateDbPath: "", stateDir: tmpDir },
      {
        nowFn: () => new Date(clockMs),
        clickStore: createClickStore({ stateDir: tmpDir, nowFn: () => clockMs, admittedStaleMs: 60000 }),
        apiFn: async () => ({ ok: true }),
        deliverFn: async () => {
          deliveryCalls += 1;
          await new Promise((r) => setTimeout(r, 15));
          return { ok: true, status: "posted", via: "user_token_reply" };
        },
        logFn: () => {},
      },
    );

    const rxA = makeRx();
    const rxB = makeRx();
    const [resA, resB] = await Promise.all([
      rxA.handleBlockActions(makeChoicePayload({ ts: "100.1", actionTs: "100.2", triggerId: "t1" })),
      rxB.handleBlockActions(makeChoicePayload({ ts: "100.1", actionTs: "100.2", triggerId: "t1" })),
    ]);
    assert.equal(deliveryCalls, 1);
    assert.equal([resA.ok, resB.ok].filter(Boolean).length, 1);

    await Promise.all([
      rxA.handleBlockActions(makeChoicePayload({ ts: "200.1", actionTs: "200.2", triggerId: "t2" })),
      rxB.handleBlockActions(makeChoicePayload({ ts: "300.1", actionTs: "300.2", triggerId: "t3" })),
    ]);
    const saved = JSON.parse(readFileSync(path.join(tmpDir, "clicks.json"), "utf8"));
    assert.ok(saved["card:CCHAN0001:100.1"]);
    assert.ok(saved["card:CCHAN0001:200.1"]);
    assert.ok(saved["card:CCHAN0001:300.1"]);
    assert.equal(saved["card:CCHAN0001:100.1"].cardUpdated, true);
    assert.equal("selectedLabel" in saved["card:CCHAN0001:100.1"], false);
    assert.equal("trigger:t1" in saved, false);
    if (process.platform !== "win32") {
      assert.equal(statSync(path.join(tmpDir, "clicks.json")).mode & 0o777, 0o600);
    }

    clockMs += 8 * 24 * 60 * 60 * 1000;
    const after8Days = await makeRx().handleBlockActions(
      makeChoicePayload({ ts: "100.1", actionTs: "999.1", triggerId: "t_late" }),
    );
    assert.equal(after8Days.ignored, true);
    assert.equal(after8Days.reason, "duplicate");
    assert.equal(deliveryCalls, 3);

    const crashStore = createClickStore({ stateDir: tmpDir, nowFn: () => clockMs, admittedStaleMs: 60000 });
    const admitted = await crashStore.admit({
      channel: "CCHAN0001",
      ts: "400.1",
      triggerId: "t4",
      selectedLabel: "5개 주문",
      selectedAt: clockMs,
    });
    assert.equal(admitted.ok, true);
    const immediateAfterCrash = await makeRx().handleBlockActions(
      makeChoicePayload({ ts: "400.1", actionTs: "400.3", triggerId: "t4_retry" }),
    );
    assert.equal(immediateAfterCrash.ignored, true);
    assert.equal(immediateAfterCrash.reason, "duplicate");
    assert.equal(deliveryCalls, 3);

    clockMs += 65000;
    const abandonedRepair = await makeRx().handleBlockActions(
      makeChoicePayload({ ts: "400.1", actionTs: "400.9", triggerId: "t4_repair" }),
    );
    assert.equal(abandonedRepair.ok, true);
    assert.equal(abandonedRepair.repaired, true);
    assert.equal(abandonedRepair.delivery.status, "uncertain");
    assert.equal(deliveryCalls, 3);
    assert.match(abandonedRepair.collapsed.blocks.at(-1).elements[0].text, /May not have posted, check thread/);

    const legacyDir = mkdtempSync(path.join(os.tmpdir(), "aside-routines-legacy-"));
    try {
      const legacyState = {
        "card:CCHAN0001:801.1": { at: clockMs, phase: "queued", via: "legacy", cardUpdated: true },
        "card:CCHAN0001:802.1": {
          at: clockMs,
          phase: "queued",
          via: "legacy",
          selectedLabel: "5개 주문",
          selectedAt: 119000,
          cardUpdated: false,
        },
      };
      writeFileSync(path.join(legacyDir, "clicks.json"), JSON.stringify(legacyState), "utf8");
      let legacyDeliveries = 0;
      const legacyRx = createReceiver(
        { botToken: "xoxb-test-token", appToken: "xapp-test-token", userToken: "xoxp-test-token", ownerId: "UOWNER001", stateDbPath: "", stateDir: legacyDir },
        {
          apiFn: async () => ({ ok: true }),
          deliverFn: async () => {
            legacyDeliveries += 1;
            return { ok: true, status: "posted", via: "user_token_reply" };
          },
          logFn: () => {},
        },
      );
      const legacyDup = await legacyRx.handleBlockActions(makeChoicePayload({ ts: "801.1", triggerId: "t_leg1" }));
      assert.equal(legacyDup.ignored, true);
      assert.equal(legacyDup.reason, "duplicate");

      const legacyRepair = await legacyRx.handleBlockActions(makeChoicePayload({ ts: "802.1", triggerId: "t_leg2" }));
      assert.equal(legacyRepair.ok, true);
      assert.equal(legacyRepair.repaired, true);
      assert.equal(legacyDeliveries, 0);
      assert.equal(legacyRepair.collapsed.blocks.at(-1).elements[0].text, 'Selected "5개 주문" · <!date^119^{time}|00:01 UTC>');
    } finally {
      rmSync(legacyDir, { recursive: true, force: true });
    }

    const emptyStoreDir = mkdtempSync(path.join(os.tmpdir(), "aside-routines-empty-"));
    try {
      writeFileSync(path.join(emptyStoreDir, "clicks.json"), "   \n", "utf8");
      const emptyStore = createClickStore({ stateDir: emptyStoreDir });
      const emptyRes = await emptyStore.admit({ channel: "CCHAN0001", ts: "1.1", triggerId: "te1", selectedLabel: "A" });
      assert.equal(emptyRes.ok, false);
      assert.equal(emptyRes.reason, "store_error");
      assert.equal(emptyRes.error, "empty_store_file");
    } finally {
      rmSync(emptyStoreDir, { recursive: true, force: true });
    }

    const lockDir = mkdtempSync(path.join(os.tmpdir(), "aside-routines-lock-"));
    try {
      const lockPath = path.join(lockDir, "clicks.lock");
      writeFileSync(lockPath, JSON.stringify({ pid: process.pid, token: "live-owner", at: Date.now() - 60000 }), "utf8");
      const oldDate = new Date(Date.now() - 60000);
      utimesSync(lockPath, oldDate, oldDate);
      const blockedStore = createClickStore({ stateDir: lockDir, staleLockMs: 50, lockTimeoutMs: 80 });
      const liveBlocked = await blockedStore.admit({ channel: "CCHAN0001", ts: "9.0", triggerId: "tl0", selectedLabel: "A" });
      assert.equal(liveBlocked.ok, false);
      assert.equal(liveBlocked.reason, "store_error");
      assert.equal(liveBlocked.error, "lock_timeout");

      writeFileSync(lockPath, JSON.stringify({ pid: 99999999, token: "dead-owner", at: Date.now() - 60000 }), "utf8");
      utimesSync(lockPath, oldDate, oldDate);
      const lockStore = createClickStore({ stateDir: lockDir, staleLockMs: 50, lockTimeoutMs: 500 });
      const acquired = await lockStore.admit({ channel: "CCHAN0001", ts: "9.1", triggerId: "tl1", selectedLabel: "A" });
      assert.equal(acquired.ok, true);
    } finally {
      rmSync(lockDir, { recursive: true, force: true });
    }

    const raceDir = mkdtempSync(path.join(os.tmpdir(), "aside-routines-2proc-"));
    try {
      const deliverUrl = pathToFileURL(path.join(ROOT, "src", "deliver.mjs")).href;
      const workerCode = `
        import { createClickStore } from ${JSON.stringify(deliverUrl)};
        const store = createClickStore({ stateDir: ${JSON.stringify(raceDir)} });
        const res = await store.admit({ channel: "CCHAN0001", ts: "777.1", triggerId: process.argv[1], selectedLabel: "Ship" });
        process.stdout.write(JSON.stringify(res));
      `;
      const runWorker = (trig) => new Promise((resolve, reject) => {
        const child = spawn(process.execPath, ["--input-type=module", "-e", workerCode, trig], {
          stdio: ["ignore", "pipe", "pipe"],
        });
        let out = "";
        let err = "";
        child.stdout.on("data", (d) => { out += String(d); });
        child.stderr.on("data", (d) => { err += String(d); });
        child.on("error", reject);
        child.on("close", (code) => {
          if (code !== 0) reject(new Error(err || `exit ${code}`));
          else resolve(JSON.parse(out));
        });
      });
      const [procA, procB] = await Promise.all([runWorker("trig_p1"), runWorker("trig_p2")]);
      assert.equal([procA.ok, procB.ok].filter(Boolean).length, 1);
      assert.equal([procA.reason, procB.reason].includes("duplicate"), true);
    } finally {
      rmSync(raceDir, { recursive: true, force: true });
    }

    const blockerFile = path.join(tmpDir, "not-a-dir");
    writeFileSync(blockerFile, "file", "utf8");
    let blockedDeliveries = 0;
    const brokenRx = createReceiver(
      { botToken: "xoxb-test-token", appToken: "xapp-test-token", userToken: "xoxp-test-token", ownerId: "UOWNER001", stateDbPath: "", stateDir: blockerFile },
      {
        apiFn: async () => ({ ok: true }),
        deliverFn: async () => {
          blockedDeliveries += 1;
          return { ok: true, status: "posted", via: "user_token_reply" };
        },
        logFn: () => {},
      },
    );
    const storeFail = await brokenRx.handleBlockActions(makeChoicePayload({ ts: "500.1", triggerId: "t5" }));
    assert.equal(storeFail.ok, false);
    assert.equal(storeFail.reason, "store_error");
    assert.equal(String(storeFail.error || "").includes(tmpDir), false);
    assert.equal(blockedDeliveries, 0);
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("B2: receiver verifies clicked button against payload.message.blocks and delivers exact visible label", async () => {
  const deliveredEvents = [];
  const apiCalls = [];
  const receiver = createReceiver(
    { botToken: "xoxb-test-token", appToken: "xapp-test-token", userToken: "xoxp-test-token", ownerId: "UOWNER001", stateDbPath: "", stateDir: "" },
    {
      apiFn: async (method, token, body) => {
        apiCalls.push({ method, token, body });
        return { ok: true };
      },
      deliverFn: async (event) => {
        deliveredEvents.push(event);
        return { ok: true, status: "posted", via: "user_token_reply" };
      },
      logFn: () => {},
    },
  );

  const forged = await receiver.handleBlockActions(
    makeChoicePayload({ actionId: "choice_other", label: "임의 버튼", value: "임의 실행" }),
  );
  assert.equal(forged.ignored, true);
  assert.equal(forged.reason, "invalid_choice_button");
  assert.equal(deliveredEvents.length, 0);
  assert.equal(apiCalls.length, 0);

  const mismatchedValuePayload = makeChoicePayload({
    actionId: "choice_2",
    label: "보류",
    value: "즉시 주문",
  });
  const valid = await receiver.handleBlockActions(mismatchedValuePayload);
  assert.equal(valid.ok, true);
  assert.equal(deliveredEvents.length, 1);
  assert.equal(deliveredEvents[0].label, "보류");
  assert.equal(deliveredEvents[0].displayLabel, "보류");
  assert.match(apiCalls[0].body.blocks.at(-1).elements[0].text, /Selected "보류"/);
});

test("B5 & P0-3: failed chat.update retries accurately, aborts non-retryable on attempt 1, repairs without re-delivering or re-invoking onSelection", async () => {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), "aside-routines-b5-"));
  try {
    let deliveryCalls = 0;
    let updateCalls = 0;
    let allowUpdate = false;
    const observed = [];
    const rx = createReceiver(
      { botToken: "xoxb-test-token", appToken: "xapp-test-token", userToken: "xoxp-test-token", ownerId: "UOWNER001", stateDbPath: "", stateDir: tmpDir },
      {
        updateRetryDelaysMs: [0, 0],
        apiFn: async (method) => {
          if (method === "chat.update") {
            updateCalls += 1;
            if (!allowUpdate) return { ok: false, error: "ratelimited" };
            return { ok: true };
          }
          return { ok: true };
        },
        deliverFn: async () => {
          deliveryCalls += 1;
          return { ok: true, status: "posted", via: "user_token_reply" };
        },
        onSelection: async (ev) => {
          observed.push(ev);
        },
        logFn: () => {},
      },
    );

    const first = await rx.handleBlockActions(makeChoicePayload({ ts: "600.1", actionTs: "600.2", triggerId: "t6_1" }));
    assert.equal(first.ok, false);
    assert.equal(first.reason, "card_update_failed");
    assert.equal(first.cardUpdated, false);
    assert.equal(first.updateAttempts, 3);
    assert.equal(deliveryCalls, 1);
    assert.equal(updateCalls, 3);
    assert.equal(observed.length, 1);

    const savedBefore = JSON.parse(readFileSync(path.join(tmpDir, "clicks.json"), "utf8"));
    assert.equal(savedBefore["card:CCHAN0001:600.1"].phase, "posted");
    assert.equal(savedBefore["card:CCHAN0001:600.1"].cardUpdated, false);

    allowUpdate = true;
    const repair = await rx.handleBlockActions(
      makeChoicePayload({ ts: "600.1", actionId: "choice_2", label: "보류", value: "보류", actionTs: "600.9", triggerId: "t6_2" }),
    );
    assert.equal(repair.ok, true);
    assert.equal(repair.repaired, true);
    assert.equal(repair.cardUpdated, true);
    assert.equal(deliveryCalls, 1);
    assert.equal(updateCalls, 4);
    assert.equal(observed.length, 1);
    assert.match(repair.collapsed.blocks.at(-1).elements[0].text, /Selected "5개 주문"/);

    const savedAfter = JSON.parse(readFileSync(path.join(tmpDir, "clicks.json"), "utf8"));
    assert.equal(savedAfter["card:CCHAN0001:600.1"].cardUpdated, true);

    const third = await rx.handleBlockActions(makeChoicePayload({ ts: "600.1", actionTs: "601.0", triggerId: "t6_3" }));
    assert.equal(third.ignored, true);
    assert.equal(third.reason, "duplicate");
    assert.equal(deliveryCalls, 1);
    assert.equal(updateCalls, 4);

    let nonRetryCalls = 0;
    const nonRetryRx = createReceiver(
      { botToken: "xoxb-test-token", appToken: "xapp-test-token", userToken: "xoxp-test-token", ownerId: "UOWNER001", stateDbPath: "", stateDir: "" },
      {
        updateRetryDelaysMs: [0, 0],
        apiFn: async () => {
          nonRetryCalls += 1;
          return { ok: false, error: "message_not_found" };
        },
        deliverFn: async () => ({ ok: true, status: "posted", via: "user_token_reply" }),
        logFn: () => {},
      },
    );
    const nonRetryRes = await nonRetryRx.handleBlockActions(makeChoicePayload({ ts: "601.1", triggerId: "t6_nr" }));
    assert.equal(nonRetryRes.ok, false);
    assert.equal(nonRetryCalls, 1);
    assert.equal(nonRetryRes.updateAttempts, 1);
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("P0-1 & P0-3: reply escaping preserves quotes, escapes control syntax, classifies uncertain vs not_sent, hides paths, and enforces 0600 pending.jsonl", async () => {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), "aside-routines-b347-"));
  try {
    const pendingPath = path.join(tmpDir, "pending.jsonl");
    writeFileSync(pendingPath, "", { mode: 0o644 });
    if (process.platform !== "win32") {
      chmodSync(pendingPath, 0o644);
    }

    assert.equal(
      buildSelectionInstruction('"A" <!here> & <@U1234567> <#C1234567>'),
      '[button] Selected ""A" &lt;!here&gt; &amp; &lt;@U1234567&gt; &lt;#C1234567&gt;"',
    );

    const event = { channel: "CCHAN0001", ts: "100.1", thread: "100.1", displayLabel: "5개 주문", user: "UOWNER001" };

    const postedWithMention = [];
    const resMention = await deliverSelection(event, {
      userToken: "xoxp-test-token",
      readChannelPolicyFn: async () => ({ botUserId: "UBOT0001", requireMention: true, status: "connected" }),
      apiFn: async (method, token, body) => {
        postedWithMention.push({ method, token, body });
        return { ok: true, ts: "100.2" };
      },
    });
    assert.equal(resMention.status, "posted");
    assert.equal(resMention.via, "user_token_reply");
    assert.equal(postedWithMention[0].body.text, '<@UBOT0001> [button] Selected "5개 주문"');

    const postedNoMention = [];
    const resNoMention = await deliverSelection(event, {
      userToken: "xoxp-test-token",
      readChannelPolicyFn: async () => ({ botUserId: "UBOT0001", requireMention: false, status: "connected" }),
      apiFn: async (method, token, body) => {
        postedNoMention.push({ method, token, body });
        return { ok: true, ts: "100.3" };
      },
    });
    assert.equal(resNoMention.status, "posted");
    assert.equal(postedNoMention[0].body.text, '[button] Selected "5개 주문"');

    const postedFallbackBot = [];
    const resFallbackBot = await deliverSelection(event, {
      userToken: "xoxp-test-token",
      asideSlackBotId: "UFALLBACK1",
      readChannelPolicyFn: async () => null,
      apiFn: async (method, token, body) => {
        postedFallbackBot.push({ method, token, body });
        return { ok: true, ts: "100.4" };
      },
    });
    assert.equal(resFallbackBot.status, "posted");
    assert.equal(postedFallbackBot[0].body.text, '<@UFALLBACK1> [button] Selected "5개 주문"');

    for (const uncertainResp of [
      { ok: false, error: "internal_error" },
      { ok: false, error: "fatal_error" },
      { ok: false, error: "service_unavailable" },
      { ok: false, error: "http_503", httpStatus: 503 },
    ]) {
      let calls = 0;
      const res = await deliverSelection(event, {
        stateDir: tmpDir,
        userToken: "xoxp-test-token",
        apiFn: async () => {
          calls += 1;
          return uncertainResp;
        },
      });
      assert.equal(res.status, "uncertain", `expected uncertain for ${JSON.stringify(uncertainResp)}`);
      assert.equal(calls, 1);
    }

    const lostReply = await deliverSelection(event, {
      stateDir: tmpDir,
      userToken: "xoxp-test-token",
      apiFn: async () => {
        throw new Error("socket hang up after post");
      },
    });
    assert.equal(lostReply.status, "uncertain");
    if (process.platform !== "win32") {
      assert.equal(statSync(pendingPath).mode & 0o777, 0o600);
    }

    for (const definiteErr of ["not_in_channel", "invalid_auth", "channel_not_found", "missing_scope", "is_archived"]) {
      const rejected = await deliverSelection(event, {
        stateDir: tmpDir,
        userToken: "xoxp-test-token",
        apiFn: async () => ({ ok: false, error: definiteErr }),
      });
      assert.equal(rejected.status, "not_sent", `expected not_sent for ${definiteErr}`);
    }

    const missingTok = await deliverSelection(event, { stateDir: tmpDir, userToken: "" });
    assert.equal(missingTok.status, "not_sent");
    assert.equal(missingTok.reason, "missing_user_token");

    const enStates = [
      [{ status: "posted" }, 'Selected "5개 주문" · <!date^119^{time}|00:01 UTC>'],
      [{ status: "not_sent" }, 'Selected "5개 주문" · <!date^119^{time}|00:01 UTC> · Not posted to thread'],
      [{ status: "uncertain" }, 'Selected "5개 주문" · <!date^119^{time}|00:01 UTC> · May not have posted, check thread'],
      [null, 'Selected "5개 주문" · <!date^119^{time}|00:01 UTC> · May not have posted, check thread'],
    ];
    for (const [delivery, expected] of enStates) {
      const collapsed = buildCollapsedMessage(makeChoicePayload().message, {
        label: "5개 주문",
        now: new Date(119000),
        delivery,
      });
      assert.equal(collapsed.blocks.at(-1).elements[0].text, expected);
    }

    const blockerFile = path.join(tmpDir, "blocked-pending-secret-segment");
    writeFileSync(blockerFile, "not-a-dir", "utf8");
    const failedPending = await deliverSelection(event, { stateDir: blockerFile, userToken: "" });
    assert.equal(failedPending.pendingRecordOk, false);
    assert.ok(failedPending.pendingRecordError);
    assert.equal(failedPending.pendingRecordError.includes("blocked-pending-secret-segment"), false);
    assert.equal(failedPending.pendingRecordError.includes(tmpDir), false);
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("direct thread reply leaves root buttons unchanged and a later valid owner click posts 1 user-token reply", async () => {
  const apiCalls = [];
  const receiver = createReceiver(
    { botToken: "xoxb-test-token", appToken: "xapp-test-token", userToken: "xoxp-test-token", ownerId: "UOWNER001", stateDbPath: "", stateDir: "" },
    {
      nowFn: () => new Date("2026-12-22T15:00:00Z"),
      readChannelPolicyFn: async () => ({ requireMention: false, botUserId: "UBOTASIDE1" }),
      apiFn: async (method, token, body) => {
        apiCalls.push({ method, token, body });
        if (method === "chat.postMessage") return { ok: true, ts: "1700000100.000100" };
        return { ok: true };
      },
      logFn: () => {},
    },
  );

  const replyEnvelope = {
    type: "events_api",
    payload: {
      event: {
        type: "message",
        channel: "CCHAN0001",
        channel_type: "channel",
        user: "UOWNER001",
        thread_ts: "1700000001.000100",
        ts: "1700000005.000100",
        text: "그냥 3개만 주문해줘",
      },
    },
  };
  const replyResult = await receiver.handleEnvelope(replyEnvelope);
  assert.equal(replyResult.ignored, true);
  assert.equal(replyResult.reason, "unsupported_envelope");
  assert.equal(apiCalls.length, 0);

  const lateClick = await receiver.handleEnvelope({
    type: "interactive",
    payload: makeChoicePayload({ actionTs: "1700000099.000100", triggerId: "trig_late" }),
  });
  assert.equal(lateClick.ok, true);
  assert.equal(apiCalls.filter((c) => c.method === "chat.postMessage").length, 1);
  assert.equal(apiCalls.filter((c) => c.method === "chat.update").length, 1);
});

test("onSelection receives a frozen snapshot so callback mutations and exceptions never corrupt receiver results", async () => {
  const observed = [];
  const apiCalls = [];
  const receiver = createReceiver(
    { botToken: "xoxb-test-token", appToken: "xapp-test-token", userToken: "xoxp-test-token", ownerId: "UOWNER001", stateDbPath: "", stateDir: "" },
    {
      apiFn: async (method, token, body) => {
        apiCalls.push({ method, token, body });
        return { ok: true };
      },
      deliverFn: async () => ({ ok: true, status: "posted", via: "user_token_reply" }),
      onSelection: async (event) => {
        observed.push(event);
        event.delivery.status = "mutated";
        throw new Error("observer boom");
      },
      logFn: () => {},
    },
  );

  const res = await receiver.handleBlockActions(makeChoicePayload({ ts: "800.1", actionTs: "800.2", triggerId: "t8_1" }));
  assert.equal(res.ok, true);
  assert.equal(res.cardUpdated, true);
  assert.equal(res.delivery.status, "posted");
  assert.equal(apiCalls.length, 1);
  assert.equal(observed.length, 1);
  assert.equal(observed[0].label, "5개 주문");
  assert.equal(observed[0].delivery.status, "posted");
});

test("locale=ko localizes collapsed card UI while keeping machine-facing Slack thread reply fixed in English", async () => {
  const apiCalls = [];
  const receiver = createReceiver(
    {
      botToken: ["xoxb", "test", "token"].join("-"),
      appToken: ["xapp", "test", "token"].join("-"),
      userToken: ["xoxp", "test", "user", "token"].join("-"),
      ownerId: "UOWNER001",
      locale: "ko",
      stateDbPath: "",
      stateDir: "",
    },
    {
      apiFn: async (method, token, body) => {
        apiCalls.push({ method, token, body });
        if (method === "chat.postMessage") return { ok: true, ts: "1700000100.000100" };
        return { ok: true };
      },
      readChannelPolicyFn: async () => ({ requireMention: false, botUserId: "UBOTASIDE1" }),
      logFn: () => {},
    },
  );

  const res = await receiver.handleBlockActions(
    makeChoicePayload({ ts: "900.1", actionTs: "900.2", triggerId: "t9_ko" }),
  );
  assert.equal(res.ok, true);
  assert.equal(res.delivery.status, "posted");
  const postCall = apiCalls.find((c) => c.method === "chat.postMessage");
  assert.equal(postCall?.body?.text, '[button] Selected "5개 주문"');
  const updateCall = apiCalls.find((c) => c.method === "chat.update");
  const ctxBlock = updateCall?.body?.blocks?.find((b) => b.block_id === "selection_record");
  assert.match(ctxBlock?.elements?.[0]?.text || "", /^선택: "5개 주문" · <!date\^\d+\^\{time\}\|\d\d:\d\d UTC>$/);

  const notSent = buildCollapsedMessage(makeChoicePayload().message, {
    label: "5개 주문",
    now: new Date("2026-12-22T20:00:00Z"),
    delivery: { status: "not_sent" },
    locale: "ko",
  });
  assert.match(notSent.text, /선택: "5개 주문" · 20:00 UTC · 스레드 게시 실패/);

  const uncertain = buildCollapsedMessage(makeChoicePayload().message, {
    label: "5개 주문",
    now: new Date("2026-12-22T20:00:00Z"),
    delivery: { status: "uncertain" },
    locale: "ko",
  });
  assert.match(uncertain.text, /선택: "5개 주문" · 20:00 UTC · 스레드에서 게시 여부 확인/);
});
