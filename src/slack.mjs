import crypto from "node:crypto";
import tls from "node:tls";

const SLACK_API_BASE = "https://slack.com/api/";
const WS_ACCEPT_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

export const MAX_WS_FRAME_BYTES = 4 * 1024 * 1024;
export const DEFAULT_WS_IDLE_TIMEOUT_MS = 60000;
export const DEFAULT_NATIVE_WS_IDLE_TIMEOUT_MS = 1800000;
export const STABLE_CONNECTION_MS = 30000;

export const GET_METHODS = new Set([
  "auth.test",
]);

export function scrubSecrets(value) {
  return String(value ?? "")
    .replace(/xox[a-z]-[^\s"'`\\,;]+/gi, "[redacted-token]")
    .replace(/xapp-[^\s"'`\\,;]+/gi, "[redacted-token]")
    .replace(/Bearer\s+\S+/gi, "Bearer [redacted]")
    .replace(/wss?:\/\/\S+/gi, "wss://...");
}

export function errorLine(error) {
  return scrubSecrets(String(error?.message || error || "unknown").split("\n")[0]);
}

export function assertValidSlackToken(token) {
  const value = String(token ?? "");
  if (!value || /[\x00-\x1f\x7f\s]/.test(value) || !/^(?:xox[a-z]|xapp)-[A-Za-z0-9-]+$/.test(value)) {
    const error = new Error("invalid Slack token format");
    error.code = "ERR_INVALID_SLACK_TOKEN";
    error.preSend = true;
    throw error;
  }
  return value;
}

export function computeWebSocketAccept(key) {
  return crypto.createHash("sha1").update(`${String(key ?? "")}${WS_ACCEPT_GUID}`).digest("base64");
}

export function buildApiRequest(method, token, body) {
  const safeToken = assertValidSlackToken(token);
  const headers = { authorization: `Bearer ${safeToken}` };
  if (GET_METHODS.has(method)) {
    const query = new URLSearchParams();
    for (const [key, value] of Object.entries(body ?? {})) {
      if (value !== undefined && value !== null) query.set(key, String(value));
    }
    const qs = query.toString();
    return { url: `${SLACK_API_BASE}${method}${qs ? `?${qs}` : ""}`, init: { method: "GET", headers } };
  }
  return {
    url: `${SLACK_API_BASE}${method}`,
    init: {
      method: "POST",
      headers: { ...headers, "content-type": "application/json; charset=utf-8" },
      body: JSON.stringify(body ?? {}),
    },
  };
}

export async function api(method, token, body, { fetch: fetchFn = globalThis.fetch } = {}) {
  const { url, init } = buildApiRequest(method, token, body);
  const response = await fetchFn(url, init);
  const httpStatus = Number(response?.status || 0);
  let parsed = null;
  try {
    parsed = await response.json();
  } catch {
    if (httpStatus >= 500) {
      return { ok: false, error: `http_${httpStatus}`, httpStatus };
    }
    if (httpStatus >= 400) {
      return { ok: false, error: `http_${httpStatus}`, httpStatus };
    }
    throw new Error("invalid JSON response from Slack API");
  }
  if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
    if (httpStatus >= 500 && parsed.ok !== true) {
      return { ...parsed, ok: false, error: parsed.error || `http_${httpStatus}`, httpStatus };
    }
    return httpStatus > 0 ? { ...parsed, httpStatus } : parsed;
  }
  return httpStatus >= 500
    ? { ok: false, error: `http_${httpStatus}`, httpStatus }
    : { ok: false, error: "invalid_response", ...(httpStatus > 0 ? { httpStatus } : {}) };
}

export async function verifyAuthIdentity({ botToken, userToken, ownerId, apiFn = api } = {}) {
  const expectedOwner = String(ownerId ?? "").trim();
  let botAuth;
  try {
    botAuth = await apiFn("auth.test", botToken, {});
  } catch (error) {
    return { ok: false, reason: "bot_auth_error", detail: `bot auth.test failed (${errorLine(error)})` };
  }
  if (!botAuth?.ok) {
    return {
      ok: false,
      reason: "bot_auth_failed",
      detail: `bot auth.test rejected (${errorLine(botAuth?.error || "unknown")})`,
    };
  }

  let userAuth;
  try {
    userAuth = await apiFn("auth.test", userToken, {});
  } catch (error) {
    return { ok: false, reason: "user_auth_error", detail: `user auth.test failed (${errorLine(error)})` };
  }
  if (!userAuth?.ok) {
    return {
      ok: false,
      reason: "user_auth_failed",
      detail: `user auth.test rejected (${errorLine(userAuth?.error || "unknown")})`,
    };
  }

  const botTeamId = String(botAuth.team_id || "").trim();
  const userTeamId = String(userAuth.team_id || "").trim();
  const userId = String(userAuth.user_id || "").trim();
  const botUserId = String(botAuth.user_id || "").trim();

  if (!userId || userId !== expectedOwner) {
    return {
      ok: false,
      reason: "owner_mismatch",
      detail: "SLACK_USER_TOKEN user_id does not match SLACK_OWNER_ID",
    };
  }
  if (!botTeamId || !userTeamId || botTeamId !== userTeamId) {
    return {
      ok: false,
      reason: "team_mismatch",
      detail: "SLACK_BOT_TOKEN and SLACK_USER_TOKEN belong to different Slack workspaces",
    };
  }

  return {
    ok: true,
    teamId: botTeamId,
    botUserId,
    userId,
    detail: "verified owner and workspace match",
  };
}

export function inspectFrameHeader(buffer, maxBytes = MAX_WS_FRAME_BYTES) {
  if (buffer.length < 2) return null;
  const first = buffer[0];
  const second = buffer[1];
  const fin = Boolean(first & 0x80);
  const opcode = first & 0x0f;
  const masked = Boolean(second & 0x80);
  let length = second & 0x7f;
  let offset = 2;
  if (length === 126) {
    if (buffer.length < 4) return null;
    length = buffer.readUInt16BE(2);
    offset = 4;
  } else if (length === 127) {
    if (buffer.length < 10) return null;
    const big = buffer.readBigUInt64BE(2);
    if (big > BigInt(maxBytes)) {
      return {
        fin,
        opcode,
        masked,
        offset: 10,
        length: big > BigInt(Number.MAX_SAFE_INTEGER) ? Infinity : Number(big),
        tooLarge: true,
      };
    }
    length = Number(big);
    offset = 10;
  }
  return { fin, opcode, masked, offset, length, tooLarge: length > maxBytes };
}

function parseHttpHeaders(headerText) {
  const lines = headerText.split("\r\n");
  const statusLine = lines[0] || "";
  const headers = new Map();
  for (let i = 1; i < lines.length; i += 1) {
    const idx = lines[i].indexOf(":");
    if (idx <= 0) continue;
    const name = lines[i].slice(0, idx).trim().toLowerCase();
    const val = lines[i].slice(idx + 1).trim();
    const prev = headers.get(name);
    headers.set(name, prev ? `${prev}, ${val}` : val);
  }
  return { statusLine, headers };
}

export class MiniWebSocket {
  constructor(url, options = {}) {
    this.listeners = new Map();
    this.buffer = Buffer.alloc(0);
    this.handshakeDone = false;
    this.fragmentOpcode = 0;
    this.fragments = [];
    this.fragmentBytes = 0;
    this.closed = false;
    this.closeEmitted = false;
    const target = new URL(url);
    if (target.protocol !== "wss:") throw new Error("MiniWebSocket only supports wss URLs");
    this.key = options.key || crypto.randomBytes(16).toString("base64");
    const connectFn = options.connectFn || tls.connect;
    this.socket = connectFn(
      { host: target.hostname, port: Number(target.port || 443), servername: target.hostname },
      () => {
        const requestPath = `${target.pathname || "/"}${target.search || ""}`;
        this.socket.write(
          `GET ${requestPath} HTTP/1.1\r\n` +
          `Host: ${target.host}\r\n` +
          "Upgrade: websocket\r\n" +
          "Connection: Upgrade\r\n" +
          `Sec-WebSocket-Key: ${this.key}\r\n` +
          "Sec-WebSocket-Version: 13\r\n\r\n",
        );
      },
    );
    this.socket.on("data", (chunk) => this.onData(chunk));
    this.socket.on("error", (error) => this.emit("error", { message: error.message }));
    this.socket.on("close", () => this.emitCloseOnce());
  }

  emitCloseOnce() {
    if (this.closeEmitted) return;
    this.closeEmitted = true;
    this.emit("close", {});
  }

  addEventListener(type, listener) {
    if (!this.listeners.has(type)) this.listeners.set(type, []);
    this.listeners.get(type).push(listener);
  }

  emit(type, event = {}) {
    for (const listener of this.listeners.get(type) || []) {
      try {
        listener(event);
      } catch {}
    }
  }

  onData(chunk) {
    if (this.closed) return;
    this.buffer = Buffer.concat([this.buffer, chunk]);
    if (!this.handshakeDone) {
      const end = this.buffer.indexOf("\r\n\r\n");
      if (end === -1) return;
      const headerText = this.buffer.subarray(0, end).toString("utf8");
      const { statusLine, headers } = parseHttpHeaders(headerText);
      const upgrade = String(headers.get("upgrade") || "").toLowerCase();
      const connection = String(headers.get("connection") || "").toLowerCase();
      const accept = String(headers.get("sec-websocket-accept") || "").trim();
      const expectedAccept = computeWebSocketAccept(this.key);
      const connectionHasUpgrade = connection.split(",").some((part) => part.trim() === "upgrade");
      if (
        !/^HTTP\/1\.1 101\b/.test(statusLine) ||
        upgrade !== "websocket" ||
        !connectionHasUpgrade ||
        accept !== expectedAccept
      ) {
        this.closed = true;
        this.emit("error", { message: `invalid websocket handshake: ${statusLine}` });
        try {
          this.socket.end();
        } catch {}
        return;
      }
      this.handshakeDone = true;
      this.buffer = this.buffer.subarray(end + 4);
      this.emit("open", {});
    }
    this.parseFrames();
  }

  failProtocol(code, message) {
    if (!this.closed && !this.socket.destroyed) {
      try {
        const closeCode = Buffer.alloc(2);
        closeCode.writeUInt16BE(code, 0);
        this.sendFrame(0x8, closeCode);
      } catch {}
    }
    this.closed = true;
    this.buffer = Buffer.alloc(0);
    this.fragmentOpcode = 0;
    this.fragments = [];
    this.fragmentBytes = 0;
    this.emit("error", { message });
    try {
      this.socket.end();
    } catch {}
  }

  rejectOversizedFrame(length) {
    this.failProtocol(1009, `websocket frame length ${length} exceeds ${MAX_WS_FRAME_BYTES} bytes`);
  }

  parseFrames() {
    for (;;) {
      const header = inspectFrameHeader(this.buffer);
      if (!header) return;
      if (header.tooLarge) {
        this.rejectOversizedFrame(header.length);
        return;
      }
      const { fin, opcode, masked, offset, length } = header;
      if (masked) {
        this.failProtocol(1002, "websocket server frame must not be masked");
        return;
      }
      if (opcode >= 0x8 && (!fin || length > 125)) {
        this.failProtocol(1002, "websocket control frame must not be fragmented or exceed 125 bytes");
        return;
      }
      if (this.buffer.length < offset + length) return;
      const payload = this.buffer.subarray(offset, offset + length);
      this.buffer = this.buffer.subarray(offset + length);
      this.handleFrame(fin, opcode, payload);
      if (this.closed) return;
    }
  }

  handleFrame(fin, opcode, payload) {
    this.emit("frame", { opcode });
    if (opcode === 0x9) {
      this.sendFrame(0xa, payload);
      return;
    }
    if (opcode === 0x8) {
      if (!this.closed && !this.socket.destroyed) {
        try {
          const replyPayload = payload.length >= 2 ? payload.subarray(0, 2) : Buffer.alloc(0);
          this.sendFrame(0x8, replyPayload);
        } catch {}
      }
      this.closed = true;
      this.emitCloseOnce();
      try {
        this.socket.end();
      } catch {}
      return;
    }
    if (opcode === 0xa) return;
    if (opcode === 0x1 || opcode === 0x2) {
      if (fin) {
        this.emit("message", { data: opcode === 0x1 ? payload.toString("utf8") : payload });
      } else {
        this.fragmentOpcode = opcode;
        this.fragments = [payload];
        this.fragmentBytes = payload.length;
      }
      return;
    }
    if (opcode === 0x0 && this.fragmentOpcode) {
      this.fragments.push(payload);
      this.fragmentBytes += payload.length;
      if (this.fragmentBytes > MAX_WS_FRAME_BYTES) {
        this.rejectOversizedFrame(this.fragmentBytes);
        return;
      }
      if (fin) {
        const whole = Buffer.concat(this.fragments);
        const kind = this.fragmentOpcode;
        this.fragmentOpcode = 0;
        this.fragments = [];
        this.fragmentBytes = 0;
        this.emit("message", { data: kind === 0x1 ? whole.toString("utf8") : whole });
      }
    }
  }

  send(data) {
    this.sendFrame(0x1, Buffer.from(String(data), "utf8"));
  }

  sendFrame(opcode, payload) {
    if (this.socket.destroyed) return;
    const mask = crypto.randomBytes(4);
    let header;
    if (payload.length < 126) {
      header = Buffer.from([0x80 | opcode, 0x80 | payload.length]);
    } else if (payload.length < 65536) {
      header = Buffer.alloc(4);
      header[0] = 0x80 | opcode;
      header[1] = 0x80 | 126;
      header.writeUInt16BE(payload.length, 2);
    } else {
      header = Buffer.alloc(10);
      header[0] = 0x80 | opcode;
      header[1] = 0x80 | 127;
      header.writeBigUInt64BE(BigInt(payload.length), 2);
    }
    const masked = Buffer.from(payload.map((byte, index) => byte ^ mask[index % 4]));
    this.socket.write(Buffer.concat([header, mask, masked]));
  }

  close() {
    if (!this.closed && !this.socket.destroyed) this.sendFrame(0x8, Buffer.alloc(0));
    this.closed = true;
    try {
      this.socket.end();
    } catch {}
  }

  terminate() {
    this.closed = true;
    try {
      this.socket.destroy();
    } catch {}
  }
}

export function backoffDelay(attempt, { baseMs = 2000, maxMs = 60000, random = Math.random } = {}) {
  const safeAttempt = Math.max(0, Math.min(12, Number.isFinite(attempt) ? Math.floor(attempt) : 0));
  const ceiling = Math.min(maxMs, baseMs * (2 ** safeAttempt));
  const floor = ceiling / 2;
  return Math.floor(floor + random() * (ceiling - floor));
}

export function createInactivityWatchdog(onIdle, timeoutMs = DEFAULT_WS_IDLE_TIMEOUT_MS) {
  let timer = null;
  let stopped = false;
  const arm = () => {
    if (stopped || !(timeoutMs > 0)) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      if (!stopped) onIdle();
    }, timeoutMs);
    if (typeof timer.unref === "function") timer.unref();
  };
  arm();
  return {
    reset: arm,
    stop() {
      stopped = true;
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
    },
  };
}

export function connectSocketMode({
  appToken,
  onEnvelope,
  apiFn = api,
  SocketClass = typeof WebSocket === "function" ? WebSocket : MiniWebSocket,
  logFn = () => {},
  idleTimeoutMs,
  closeGraceMs,
  reconnectBaseMs = 2000,
  reconnectMaxMs = 60000,
  signal,
} = {}) {
  if (!appToken) throw new Error("connectSocketMode: appToken is required");
  assertValidSlackToken(appToken);
  let closed = false;
  let reconnectAttempt = 0;
  let currentSocket = null;
  let reconnectTimer = null;
  let watchdog = null;
  let stableTimer = null;
  let closeGraceTimer = null;

  const stopTimers = () => {
    if (watchdog) {
      watchdog.stop();
      watchdog = null;
    }
    if (stableTimer) {
      clearTimeout(stableTimer);
      stableTimer = null;
    }
    if (closeGraceTimer) {
      clearTimeout(closeGraceTimer);
      closeGraceTimer = null;
    }
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
  };

  const close = () => {
    if (closed) return;
    closed = true;
    stopTimers();
    try {
      currentSocket?.close();
    } catch {}
    currentSocket = null;
  };

  if (signal) {
    if (signal.aborted) {
      close();
      return { close };
    }
    signal.addEventListener("abort", close, { once: true });
  }

  const scheduleReconnect = (why) => {
    if (closed || reconnectTimer) return;
    const delay = backoffDelay(reconnectAttempt, { baseMs: reconnectBaseMs, maxMs: reconnectMaxMs });
    reconnectAttempt = Math.min(reconnectAttempt + 1, 12);
    logFn("reconnect", `${why}; retrying in ${delay}ms`);
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      connect();
    }, delay);
  };

  const connect = async () => {
    if (closed) return;
    let url = "";
    try {
      const result = await apiFn("apps.connections.open", appToken, {});
      if (!result?.ok || !result.url) throw new Error(result?.error || "apps.connections.open failed");
      url = result.url;
    } catch (error) {
      logFn("error", `apps.connections.open ${errorLine(error)}`);
      scheduleReconnect("connection open failed");
      return;
    }
    if (closed) return;

    let socket;
    try {
      socket = new SocketClass(url);
    } catch (error) {
      logFn("error", `socket create ${errorLine(error)}`);
      scheduleReconnect("socket create failed");
      return;
    }
    currentSocket = socket;
    let reopened = false;
    const hasFrameEvents = socket instanceof MiniWebSocket;
    const effectiveIdleMs = idleTimeoutMs ?? (hasFrameEvents ? DEFAULT_WS_IDLE_TIMEOUT_MS : DEFAULT_NATIVE_WS_IDLE_TIMEOUT_MS);
    const effectiveCloseGraceMs = closeGraceMs ?? Math.min(2000, Math.max(20, effectiveIdleMs));

    const again = (why) => {
      if (reopened || closed) return;
      reopened = true;
      if (currentSocket === socket) currentSocket = null;
      if (watchdog) {
        watchdog.stop();
        watchdog = null;
      }
      if (stableTimer) {
        clearTimeout(stableTimer);
        stableTimer = null;
      }
      if (closeGraceTimer) {
        clearTimeout(closeGraceTimer);
        closeGraceTimer = null;
      }
      scheduleReconnect(why);
    };

    const forceCloseAndReconnect = (why) => {
      try {
        socket.close();
      } catch {}
      if (closeGraceTimer || reopened || closed) return;
      closeGraceTimer = setTimeout(() => {
        closeGraceTimer = null;
        if (reopened || closed) return;
        try {
          if (typeof socket.terminate === "function") socket.terminate();
          else if (typeof socket.socket?.destroy === "function") socket.socket.destroy();
        } catch {}
        again(why);
      }, effectiveCloseGraceMs);
      if (typeof closeGraceTimer.unref === "function") closeGraceTimer.unref();
    };

    watchdog = createInactivityWatchdog(() => {
      logFn("watchdog", `no frame for ${effectiveIdleMs}ms; closing socket`);
      forceCloseAndReconnect("idle timeout");
    }, effectiveIdleMs);

    socket.addEventListener("open", () => {
      if (reopened || closed || currentSocket !== socket) return;
      logFn("connected");
      watchdog?.reset();
      stableTimer = setTimeout(() => {
        reconnectAttempt = 0;
      }, STABLE_CONNECTION_MS);
    });
    socket.addEventListener("frame", () => {
      if (reopened || closed || currentSocket !== socket) return;
      watchdog?.reset();
    });
    socket.addEventListener("message", (event) => {
      if (reopened || closed || currentSocket !== socket) return;
      watchdog?.reset();
      let envelope;
      try {
        const raw = typeof event.data === "string" ? event.data : Buffer.from(event.data).toString("utf8");
        envelope = JSON.parse(raw);
      } catch {
        logFn("error", "unparsable frame");
        return;
      }
      if (envelope.envelope_id) {
        try {
          socket.send(JSON.stringify({ envelope_id: envelope.envelope_id }));
        } catch (error) {
          logFn("error", `ack ${errorLine(error)}`);
        }
      }
      if (envelope.type === "hello") {
        logFn("hello");
        return;
      }
      if (envelope.type === "disconnect") {
        logFn("disconnect", envelope.reason || "");
        forceCloseAndReconnect("disconnect");
        return;
      }
      setTimeout(() => {
        Promise.resolve()
          .then(() => onEnvelope?.(envelope))
          .catch((error) => {
            logFn("error", `envelope ${errorLine(error)}`);
          });
      }, 0);
    });
    socket.addEventListener("close", () => again("closed"));
    socket.addEventListener("error", (event) => {
      logFn("error", `socket ${errorLine(event?.message || "error")}`);
      again("socket error");
    });
  };

  void connect();
  return { close };
}
