import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { EventEmitter } from "node:events";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { deliverSelection } from "../src/deliver.mjs";
import { createReceiver } from "../src/receiver.mjs";
import { MiniWebSocket, api, assertValidSlackToken, computeWebSocketAccept, connectSocketMode } from "../src/slack.mjs";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

test("W5: slow first app_home_opened does not delay Socket Mode ack of a second event", async () => {
  const acks = [];
  const sockets = [];
  class FakeSocket extends EventEmitter {
    constructor(url) {
      super();
      this.url = url;
      sockets.push(this);
      queueMicrotask(() => this.emit("open", {}));
    }
    addEventListener(type, fn) {
      this.on(type, fn);
    }
    send(data) {
      acks.push({ at: Date.now(), data: JSON.parse(data) });
    }
    close() {
      this.emit("close", {});
    }
  }

  let handled = 0;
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
      SocketClass: FakeSocket,
      apiFn: async (method) => {
        if (method === "apps.connections.open") return { ok: true, url: "wss://example.invalid/link" };
        return { ok: true };
      },
      readRoutinesFn: async () => {
        handled += 1;
        await new Promise((resolve) => setTimeout(resolve, 120));
        return { ok: true, measuredAt: "12:00", counts: { active: 0, regular: 0, oneOff: 0, paused: 0 }, routines: [] };
      },
      logFn: () => {},
    },
  );

  const handle = receiver.start();
  try {
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(sockets.length, 1);
    const start = Date.now();
    sockets[0].emit("message", {
      data: JSON.stringify({
        envelope_id: "env_1",
        type: "events_api",
        payload: { event: { type: "app_home_opened", tab: "home", user: "UOWNER001" } },
      }),
    });
    sockets[0].emit("message", {
      data: JSON.stringify({
        envelope_id: "env_2",
        type: "events_api",
        payload: { event: { type: "app_home_opened", tab: "home", user: "UOWNER001" } },
      }),
    });

    assert.equal(acks.length, 2);
    assert.equal(acks[0].data.envelope_id, "env_1");
    assert.equal(acks[1].data.envelope_id, "env_2");
    assert.ok(acks[1].at - start < 50, `second ack took ${acks[1].at - start}ms`);

    await new Promise((resolve) => setTimeout(resolve, 180));
    assert.equal(handled, 2);
  } finally {
    handle.close();
  }
});

test("W6: inactivity watchdog forces cleanup and reconnects once even when socket.close never emits close", async () => {
  let connectCount = 0;
  const createdSockets = [];
  class StuckCloseSocket extends EventEmitter {
    constructor(url) {
      super();
      this.url = url;
      this.closeCalls = 0;
      this.terminated = false;
      createdSockets.push(this);
      queueMicrotask(() => this.emit("open", {}));
    }
    addEventListener(type, fn) {
      this.on(type, fn);
    }
    close() {
      this.closeCalls += 1;
    }
    terminate() {
      this.terminated = true;
    }
  }

  const handle = connectSocketMode({
    appToken: "xapp-test-token",
    SocketClass: StuckCloseSocket,
    idleTimeoutMs: 25,
    closeGraceMs: 20,
    reconnectBaseMs: 20,
    reconnectMaxMs: 40,
    apiFn: async () => {
      connectCount += 1;
      return { ok: true, url: `wss://example.invalid/${connectCount}` };
    },
    logFn: () => {},
  });

  try {
    await new Promise((resolve) => setTimeout(resolve, 120));
    assert.ok(connectCount >= 2, `expected reconnect when close event never fires, got ${connectCount}`);
    assert.equal(createdSockets[0].closeCalls, 1);
    assert.equal(createdSockets[0].terminated, true);

    const countBeforeLateClose = connectCount;
    createdSockets[0].emit("close", {});
    await new Promise((resolve) => setTimeout(resolve, 15));
    assert.ok(connectCount <= countBeforeLateClose + 1);
  } finally {
    handle.close();
  }
});

test("W6 & B7: MiniWebSocket verifies Sec-WebSocket-Accept, echoes Close frame, rejects masked server or fragmented control frames, and validates tokens", async () => {
  class FakeTlsSocket extends EventEmitter {
    constructor() {
      super();
      this.written = [];
      this.ended = false;
      this.destroyed = false;
    }
    write(chunk) {
      this.written.push(Buffer.from(chunk));
    }
    end() {
      this.ended = true;
    }
    destroy() {
      this.destroyed = true;
    }
  }

  const badTls = new FakeTlsSocket();
  const badErrors = [];
  const badWs = new MiniWebSocket("wss://example.invalid/ws", {
    key: "dGhlIHNhbXBsZSBub25jZQ==",
    connectFn: (_opts, cb) => {
      queueMicrotask(cb);
      return badTls;
    },
  });
  badWs.addEventListener("error", (ev) => badErrors.push(ev));
  badWs.onData(Buffer.from("HTTP/1.1 101 Switching Protocols\r\n\r\n"));
  assert.equal(badWs.handshakeDone, false);
  assert.equal(badErrors.length, 1);
  assert.equal(badTls.ended, true);

  const goodTls = new FakeTlsSocket();
  let opened = 0;
  let closed = 0;
  const goodKey = "dGhlIHNhbXBsZSBub25jZQ==";
  const goodAccept = computeWebSocketAccept(goodKey);
  const goodWs = new MiniWebSocket("wss://example.invalid/ws", {
    key: goodKey,
    connectFn: (_opts, cb) => {
      queueMicrotask(cb);
      return goodTls;
    },
  });
  goodWs.addEventListener("open", () => {
    opened += 1;
  });
  goodWs.addEventListener("close", () => {
    closed += 1;
  });
  goodWs.onData(
    Buffer.from(
      `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${goodAccept}\r\n\r\n`,
    ),
  );
  assert.equal(goodWs.handshakeDone, true);
  assert.equal(opened, 1);

  goodTls.written.length = 0;
  goodWs.onData(Buffer.from([0x88, 0x00]));
  assert.equal(closed, 1);
  assert.equal(goodTls.written.length, 1);
  assert.equal(goodTls.written[0][0] & 0x0f, 0x8);

  const maskedTls = new FakeTlsSocket();
  const maskedErrors = [];
  const maskedWs = new MiniWebSocket("wss://example.invalid/ws", {
    key: goodKey,
    connectFn: (_opts, cb) => {
      queueMicrotask(cb);
      return maskedTls;
    },
  });
  maskedWs.addEventListener("error", (ev) => maskedErrors.push(ev));
  maskedWs.onData(
    Buffer.from(
      `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${goodAccept}\r\n\r\n`,
    ),
  );
  maskedWs.onData(Buffer.from([0x81, 0x80, 0x01, 0x02, 0x03, 0x04]));
  assert.equal(maskedErrors.length, 1);
  assert.match(maskedErrors[0].message, /must not be masked/);

  const fragCtrlTls = new FakeTlsSocket();
  const fragCtrlErrors = [];
  const fragCtrlWs = new MiniWebSocket("wss://example.invalid/ws", {
    key: goodKey,
    connectFn: (_opts, cb) => {
      queueMicrotask(cb);
      return fragCtrlTls;
    },
  });
  fragCtrlWs.addEventListener("error", (ev) => fragCtrlErrors.push(ev));
  fragCtrlWs.onData(
    Buffer.from(
      `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${goodAccept}\r\n\r\n`,
    ),
  );
  fragCtrlWs.onData(Buffer.from([0x09, 0x00]));
  assert.equal(fragCtrlErrors.length, 1);
  assert.match(fragCtrlErrors[0].message, /control frame/);

  const http503 = await api("chat.postMessage", "xoxp-valid-123", { channel: "CCHAN0001", text: "hi" }, {
    fetch: async () => ({
      status: 503,
      json: async () => {
        throw new Error("not json");
      },
    }),
  });
  assert.equal(http503.ok, false);
  assert.equal(http503.httpStatus, 503);
  assert.equal(http503.error, "http_503");

  assert.throws(() => assertValidSlackToken("xoxb-bad\nextra"), /invalid Slack token format/);
  assert.throws(() => assertValidSlackToken("not-a-token"), /invalid Slack token format/);
  assert.equal(assertValidSlackToken("xoxb-valid-123"), "xoxb-valid-123");
});

test("P0-4: external sqlite3 CLI child process inherits zero SLACK_* tokens across real OS processes", () => {
  const storeUrl = pathToFileURL(path.join(ROOT, "src", "store.mjs")).href;
  const script = `
    import { execFile } from "node:child_process";
    import { queryReadOnlySqlite } from ${JSON.stringify(storeUrl)};
    const rows = await queryReadOnlySqlite(":memory:", "SELECT 1", [], {
      forceCli: true,
      execFileFn: (_file, _args, opts, cb) => {
        execFile(
          process.execPath,
          [
            "-e",
            "process.stdout.write(JSON.stringify([{ keys: Object.keys(process.env).sort(), bot: process.env.SLACK_BOT_TOKEN || '', app: process.env.SLACK_APP_TOKEN || '', user: process.env.SLACK_USER_TOKEN || '', extra: process.env.CUSTOM_SECRET || '', hasPath: Boolean(process.env.PATH || process.env.Path) }]))",
          ],
          opts,
          cb,
        );
      },
    });
    process.stdout.write(JSON.stringify(rows[0]));
  `;
  const raw = execFileSync(process.execPath, ["--input-type=module", "-e", script], {
    encoding: "utf8",
    env: {
      PATH: process.env.PATH || "/usr/bin:/bin",
      HOME: process.env.HOME || "",
      SLACK_BOT_TOKEN: "xoxb-child-leak-check",
      SLACK_APP_TOKEN: "xapp-child-leak-check",
      SLACK_USER_TOKEN: "xoxp-child-leak-check",
      CUSTOM_SECRET: "should-not-inherit",
    },
  });
  const captured = JSON.parse(raw);
  assert.equal(captured.bot, "");
  assert.equal(captured.app, "");
  assert.equal(captured.user, "");
  assert.equal(captured.extra, "");
  assert.equal(captured.hasPath, true);
  assert.equal(captured.keys.some((k) => k.startsWith("SLACK_")), false);
});

test("deliverSelection treats malformed SLACK_USER_TOKEN as definite not_sent instead of uncertain", async () => {
  let called = 0;
  const result = await deliverSelection(
    {
      channel: "CCHAN0001",
      ts: "1766400010.000100",
      thread: "1766400010.000100",
      label: "Ship",
      displayLabel: "Ship",
    },
    {
      userToken: "xoxp-bad\nextra",
      readChannelPolicyFn: async () => ({ requireMention: false, botUserId: "" }),
      apiFn: async () => {
        called += 1;
        return { ok: true };
      },
    },
  );
  assert.equal(called, 0);
  assert.equal(result.ok, false);
  assert.equal(result.status, "not_sent");
  assert.equal(result.reason, "invalid_user_token");
});
