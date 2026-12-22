import crypto from "node:crypto";
import {
  appendFileSync,
  chmodSync,
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { isSlackChannelId, isUserTokenFormat } from "./config.mjs";
import { api, errorLine } from "./slack.mjs";
import { readSlackChannelPolicy } from "./store.mjs";

const DEFAULT_LOCK_TIMEOUT_MS = 5000;
const DEFAULT_STALE_LOCK_MS = 30000;
const DEFAULT_ADMITTED_STALE_MS = 60000;

const TRANSIENT_RENAME_ERROR_CODES = new Set([
  "EPERM",
  "EBUSY",
  "EACCES",
]);

const UNCERTAIN_SLACK_ERRORS = new Set([
  "internal_error",
  "fatal_error",
  "service_unavailable",
  "request_timeout",
]);

let tmpCounter = 0;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function safeChmodSync(filePath, mode) {
  if (process.platform === "win32") return;
  chmodSync(filePath, mode);
}

function renameWithRetrySync(fromPath, toPath) {
  const maxAttempts = process.platform === "win32" ? 4 : 1;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      renameSync(fromPath, toPath);
      return;
    } catch (error) {
      if (attempt >= maxAttempts || !TRANSIENT_RENAME_ERROR_CODES.has(String(error?.code || ""))) {
        throw error;
      }
      sleepSync(25 * attempt);
    }
  }
}

function safeFsError(error) {
  const code = String(error?.code || "").trim();
  if (/^[A-Z0-9_]+$/.test(code)) return `fs_${code.toLowerCase()}`;
  const msg = String(error?.message || "");
  if (msg === "click store lock timeout") return "lock_timeout";
  if (msg === "invalid click store format") return "invalid_store_format";
  if (msg === "empty click store file") return "empty_store_file";
  return "store_io_error";
}

function normalizeReplyLabel(value) {
  return String(value ?? "").replace(/[\r\n]+/g, " ").trim();
}

function escapeSlackReplyText(value) {
  return normalizeReplyLabel(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function writeJsonAtomic(filePath, data) {
  mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 });
  tmpCounter += 1;
  const tmpPath = `${filePath}.tmp.${process.pid}.${Date.now()}.${tmpCounter}`;
  try {
    writeFileSync(tmpPath, JSON.stringify(data, null, 2) + "\n", { encoding: "utf8", mode: 0o600 });
    safeChmodSync(tmpPath, 0o600);
    renameWithRetrySync(tmpPath, filePath);
    safeChmodSync(filePath, 0o600);
  } catch (error) {
    try {
      unlinkSync(tmpPath);
    } catch {}
    throw error;
  }
}

function readJsonStore(filePath) {
  if (!existsSync(filePath)) return {};
  const raw = readFileSync(filePath, "utf8").trim();
  if (!raw) {
    throw new Error("empty click store file");
  }
  const parsed = JSON.parse(raw);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("invalid click store format");
  }
  return parsed;
}

function appendPending(stateDir, entry) {
  if (!stateDir) return { ok: true };
  const filePath = path.join(stateDir, "pending.jsonl");
  try {
    mkdirSync(stateDir, { recursive: true, mode: 0o700 });
    appendFileSync(
      filePath,
      JSON.stringify({ at: new Date().toISOString(), ...entry }) + "\n",
      { encoding: "utf8", mode: 0o600 },
    );
    safeChmodSync(filePath, 0o600);
    return { ok: true };
  } catch (error) {
    return { ok: false, error: safeFsError(error) };
  }
}

function isProcessAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === "EPERM";
  }
}

function readLockMetadata(lockPath) {
  try {
    const parsed = JSON.parse(readFileSync(lockPath, "utf8"));
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

async function acquireFileLock(stateDir, { lockTimeoutMs = DEFAULT_LOCK_TIMEOUT_MS, staleLockMs = DEFAULT_STALE_LOCK_MS } = {}) {
  mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  const lockPath = path.join(stateDir, "clicks.lock");
  const token = crypto.randomBytes(16).toString("hex");
  const deadline = Date.now() + lockTimeoutMs;
  for (;;) {
    try {
      const fd = openSync(lockPath, "wx", 0o600);
      try {
        writeFileSync(fd, JSON.stringify({ pid: process.pid, token, at: Date.now() }) + "\n", "utf8");
      } finally {
        closeSync(fd);
      }
      return () => {
        try {
          const current = readLockMetadata(lockPath);
          if (current?.token === token) {
            unlinkSync(lockPath);
          }
        } catch {}
      };
    } catch (error) {
      if (error?.code !== "EEXIST") throw error;
      try {
        const stats = statSync(lockPath);
        if (Date.now() - stats.mtimeMs > staleLockMs) {
          const meta = readLockMetadata(lockPath);
          const ownerAlive = meta && Number.isInteger(meta.pid) && isProcessAlive(meta.pid);
          if (!ownerAlive) {
            const recheck = readLockMetadata(lockPath);
            if ((recheck?.token || "") === (meta?.token || "")) {
              unlinkSync(lockPath);
              continue;
            }
          }
        }
      } catch (statErr) {
        if (statErr?.code === "ENOENT") continue;
      }
      if (Date.now() >= deadline) {
        throw new Error("click store lock timeout");
      }
      await sleep(10);
    }
  }
}

export function createClickStore({
  stateDir = "",
  lockTimeoutMs = DEFAULT_LOCK_TIMEOUT_MS,
  staleLockMs = DEFAULT_STALE_LOCK_MS,
  admittedStaleMs = DEFAULT_ADMITTED_STALE_MS,
  nowFn = () => Date.now(),
} = {}) {
  const filePath = stateDir ? path.join(stateDir, "clicks.json") : "";
  let memoryData = {};
  let localQueue = Promise.resolve();

  const runExclusive = (task) => {
    const run = async () => {
      if (!filePath) {
        return task(memoryData, (next) => {
          memoryData = next;
        });
      }
      const release = await acquireFileLock(stateDir, { lockTimeoutMs, staleLockMs });
      try {
        const current = readJsonStore(filePath);
        let dirty = false;
        let nextData = current;
        const result = await task(current, (updated) => {
          nextData = updated;
          dirty = true;
        });
        if (dirty) {
          writeJsonAtomic(filePath, nextData);
        }
        return result;
      } finally {
        release();
      }
    };
    const nextPromise = localQueue.then(run, run);
    localQueue = nextPromise.catch(() => {});
    return nextPromise;
  };

  return {
    async admit({ channel = "", ts = "", triggerId = "", selectedLabel = "", selectedAt = 0 } = {}) {
      const cardKey = channel && ts ? `card:${channel}:${ts}` : "";
      if (!cardKey) return { ok: false, reason: "missing_key" };
      const triggerKey = triggerId ? `trigger:${triggerId}` : "";

      try {
        return await runExclusive((data, save) => {
          const nowMs = nowFn();
          const existingCard = data[cardKey];
          if (existingCard) {
            if (existingCard.cardUpdated === false && existingCard.phase && existingCard.phase !== "admitted") {
              return { ok: true, mode: "repair_card", cardKey, record: { ...existingCard } };
            }
            if (
              existingCard.cardUpdated === false &&
              existingCard.phase === "admitted" &&
              Number.isFinite(admittedStaleMs) &&
              admittedStaleMs > 0 &&
              nowMs - Number(existingCard.at || 0) >= admittedStaleMs
            ) {
              const abandoned = {
                ...existingCard,
                phase: "uncertain",
                via: "interrupted",
              };
              save({ ...data, [cardKey]: abandoned });
              return { ok: true, mode: "repair_card", cardKey, record: { ...abandoned } };
            }
            return { ok: false, reason: "duplicate", key: cardKey, record: { ...existingCard } };
          }
          if (triggerKey && data[triggerKey]) {
            return { ok: false, reason: "duplicate", key: triggerKey };
          }
          const record = {
            at: nowMs,
            phase: "admitted",
            via: "",
            selectedLabel: String(selectedLabel || ""),
            selectedAt: Number.isFinite(selectedAt) && selectedAt > 0 ? selectedAt : nowMs,
            cardUpdated: false,
          };
          const next = { ...data, [cardKey]: record };
          if (triggerKey) next[triggerKey] = { at: nowMs, cardKey };
          save(next);
          const keys = [cardKey, ...(triggerKey ? [triggerKey] : [])];
          return { ok: true, mode: "deliver", cardKey, keys, record: { ...record } };
        });
      } catch (error) {
        return { ok: false, reason: "store_error", error: safeFsError(error) };
      }
    },

    async recordOutcome(cardKey, outcome = {}) {
      if (!cardKey) return { ok: false, reason: "missing_key" };
      try {
        return await runExclusive((data, save) => {
          const nowMs = nowFn();
          const current = data[cardKey] || { at: nowMs, cardUpdated: false };
          const updated = {
            ...current,
            phase: outcome.phase || outcome.status || current.phase || "not_sent",
            via: outcome.via !== undefined ? String(outcome.via || "") : String(current.via || ""),
            selectedLabel: outcome.selectedLabel !== undefined ? String(outcome.selectedLabel) : String(current.selectedLabel || ""),
            selectedAt: outcome.selectedAt !== undefined ? outcome.selectedAt : (current.selectedAt ?? nowMs),
            cardUpdated: outcome.cardUpdated !== undefined ? Boolean(outcome.cardUpdated) : Boolean(current.cardUpdated),
          };
          save({ ...data, [cardKey]: updated });
          return { ok: true, record: { ...updated } };
        });
      } catch (error) {
        return { ok: false, reason: "store_error", error: safeFsError(error) };
      }
    },

    async markCardUpdated(cardKey, cardUpdated = true) {
      if (!cardKey) return { ok: false, reason: "missing_key" };
      try {
        return await runExclusive((data, save) => {
          const current = data[cardKey];
          if (!current) return { ok: false, reason: "not_found" };
          const done = Boolean(cardUpdated);
          const next = { ...data };
          if (done) {
            next[cardKey] = {
              at: current.at,
              phase: current.phase || "not_sent",
              cardUpdated: true,
            };
            for (const [key, entry] of Object.entries(next)) {
              if (key.startsWith("trigger:") && entry?.cardKey === cardKey) {
                delete next[key];
              }
            }
          } else {
            next[cardKey] = { ...current, cardUpdated: false };
          }
          save(next);
          return { ok: true, record: { ...next[cardKey] } };
        });
      } catch (error) {
        return { ok: false, reason: "store_error", error: safeFsError(error) };
      }
    },
  };
}

export function buildSelectionInstruction(displayLabel) {
  const safe = escapeSlackReplyText(displayLabel);
  return safe ? `[button] Selected "${safe}"` : "[button] Selected option";
}

function withPendingStatus(result, pendingRes) {
  if (pendingRes && !pendingRes.ok) {
    return { ...result, pendingRecordOk: false, pendingRecordError: pendingRes.error };
  }
  return result;
}

function isUncertainSlackResponse(posted) {
  const httpStatus = Number(posted?.httpStatus || 0);
  if (httpStatus >= 500) return true;
  const errCode = String(posted?.error || "").trim().toLowerCase();
  if (UNCERTAIN_SLACK_ERRORS.has(errCode)) return true;
  return /^http_5\d\d$/.test(errCode);
}

export async function deliverSelection(event, options = {}) {
  const channel = String(event?.channel || "").trim();
  const ts = String(event?.ts || "").trim();
  const thread = String(event?.thread || ts).trim();
  const displayLabel = normalizeReplyLabel(event?.displayLabel || event?.label || "");
  const instruction = buildSelectionInstruction(displayLabel);

  if (!isSlackChannelId(channel)) {
    return {
      ok: false,
      status: "not_sent",
      via: "none",
      reason: "unsupported_channel",
    };
  }
  if (!thread) {
    return {
      ok: false,
      status: "not_sent",
      via: "none",
      reason: "missing_thread",
    };
  }

  const stateDbPath = options.stateDbPath || "";
  const userToken = String(options.userToken || "").trim();
  const asideSlackBotId = String(options.asideSlackBotId || "").trim();
  const stateDir = options.stateDir || "";
  const apiFn = options.apiFn || api;
  const readChannelPolicyFn = options.readChannelPolicyFn || ((db) => readSlackChannelPolicy(db));

  if (!userToken) {
    const pendingRes = appendPending(stateDir, {
      status: "not_sent",
      channel,
      ts,
      thread,
      via: "none",
      reason: "missing_user_token",
    });
    return withPendingStatus(
      { ok: false, status: "not_sent", via: "none", reason: "missing_user_token" },
      pendingRes,
    );
  }

  if (!isUserTokenFormat(userToken)) {
    const pendingRes = appendPending(stateDir, {
      status: "not_sent",
      channel,
      ts,
      thread,
      via: "user_token_reply",
      reason: "invalid_user_token",
    });
    return withPendingStatus(
      { ok: false, status: "not_sent", via: "user_token_reply", reason: "invalid_user_token" },
      pendingRes,
    );
  }

  let policy = null;
  if (options.readChannelPolicyFn || stateDbPath) {
    try {
      policy = await readChannelPolicyFn(stateDbPath);
    } catch {
      policy = null;
    }
  }
  const requireMention = policy && typeof policy.requireMention === "boolean" ? policy.requireMention : true;
  const botUserId = String(policy?.botUserId || "").trim() || asideSlackBotId;
  const mentionedBotId = requireMention !== false && botUserId ? botUserId : "";
  const threadText = mentionedBotId ? `<@${mentionedBotId}> ${instruction}` : instruction;

  try {
    const posted = await apiFn("chat.postMessage", userToken, {
      channel,
      thread_ts: thread,
      text: threadText,
    });
    if (posted?.ok) {
      return {
        ok: true,
        status: "posted",
        via: "user_token_reply",
        messageTs: posted.ts || "",
        mentionedBotId,
        requireMention,
      };
    }
    if (posted && posted.ok === false) {
      const apiError = errorLine(posted.error || "chat.postMessage failed");
      if (isUncertainSlackResponse(posted)) {
        const pendingRes = appendPending(stateDir, {
          status: "uncertain",
          channel,
          ts,
          thread,
          via: "user_token_reply",
          reason: "slack_api_uncertain",
        });
        return withPendingStatus(
          { ok: false, status: "uncertain", via: "user_token_reply", reason: "slack_api_uncertain", apiError },
          pendingRes,
        );
      }
      const pendingRes = appendPending(stateDir, {
        status: "not_sent",
        channel,
        ts,
        thread,
        via: "user_token_reply",
        reason: "slack_api_error",
      });
      return withPendingStatus(
        { ok: false, status: "not_sent", via: "user_token_reply", reason: "slack_api_error", apiError },
        pendingRes,
      );
    }
    const pendingRes = appendPending(stateDir, {
      status: "uncertain",
      channel,
      ts,
      thread,
      via: "user_token_reply",
      reason: "response_lost",
    });
    return withPendingStatus(
      { ok: false, status: "uncertain", via: "user_token_reply", reason: "response_lost" },
      pendingRes,
    );
  } catch (error) {
    if (error?.preSend === true || error?.code === "ERR_INVALID_SLACK_TOKEN") {
      const pendingRes = appendPending(stateDir, {
        status: "not_sent",
        channel,
        ts,
        thread,
        via: "user_token_reply",
        reason: "invalid_user_token",
      });
      return withPendingStatus(
        { ok: false, status: "not_sent", via: "user_token_reply", reason: "invalid_user_token" },
        pendingRes,
      );
    }
    const pendingRes = appendPending(stateDir, {
      status: "uncertain",
      channel,
      ts,
      thread,
      via: "user_token_reply",
      reason: "response_lost",
    });
    return withPendingStatus(
      { ok: false, status: "uncertain", via: "user_token_reply", reason: "response_lost" },
      pendingRes,
    );
  }
}
