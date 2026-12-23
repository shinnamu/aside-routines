import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { buildMinimalChildEnv } from "./config.mjs";

export const ROUTINE_SQL_QUERIES = Object.freeze({
  list:
    "SELECT r.id, r.name, r.status, r.rrule, r.next_run_at, r.channel_id, " +
    "(SELECT COUNT(*) FROM sessions s WHERE s.routine_id = r.id) AS run_count, " +
    "(SELECT MAX(s.created_at) FROM sessions s WHERE s.routine_id = r.id) AS last_run_at, " +
    "(SELECT s.status FROM sessions s WHERE s.routine_id = r.id ORDER BY s.created_at DESC LIMIT 1) AS last_run_status " +
    "FROM routines r " +
    "WHERE r.deleted_at IS NULL AND r.status IN ('active', 'paused') AND (r.type IS NULL OR r.type != 'internal') " +
    "ORDER BY CASE r.status WHEN 'active' THEN 0 ELSE 1 END, " +
    "CASE WHEN r.next_run_at IS NULL THEN 1 ELSE 0 END, r.next_run_at ASC, r.id ASC",
  listLegacy:
    "SELECT r.id, r.name, r.status, r.rrule, r.next_run_at, r.channel_id, " +
    "(SELECT COUNT(*) FROM sessions s WHERE s.routine_id = r.id) AS run_count, " +
    "(SELECT MAX(s.created_at) FROM sessions s WHERE s.routine_id = r.id) AS last_run_at, " +
    "(SELECT s.status FROM sessions s WHERE s.routine_id = r.id ORDER BY s.created_at DESC LIMIT 1) AS last_run_status " +
    "FROM routines r " +
    "WHERE r.deleted_at IS NULL AND r.status IN ('active', 'paused') " +
    "ORDER BY CASE r.status WHEN 'active' THEN 0 ELSE 1 END, " +
    "CASE WHEN r.next_run_at IS NULL THEN 1 ELSE 0 END, r.next_run_at ASC, r.id ASC",
  byId:
    "SELECT r.id, r.name, r.status, r.rrule, r.next_run_at, r.session_config, r.channel_id, " +
    "(SELECT COUNT(*) FROM sessions s WHERE s.routine_id = r.id) AS run_count, " +
    "(SELECT MAX(s.created_at) FROM sessions s WHERE s.routine_id = r.id) AS last_run_at, " +
    "(SELECT s.status FROM sessions s WHERE s.routine_id = r.id ORDER BY s.created_at DESC LIMIT 1) AS last_run_status " +
    "FROM routines r WHERE r.id = ? AND r.deleted_at IS NULL LIMIT 1",
  runs:
    "SELECT id, status, created_at, updated_at FROM sessions " +
    "WHERE routine_id = ? ORDER BY created_at DESC LIMIT ?",
  slackChannelPolicy:
    "SELECT c.bot_user_id, c.status, p.policy_json " +
    "FROM channel_connections c " +
    "LEFT JOIN channel_policies p ON p.connection_id = c.id " +
    "WHERE c.platform = 'slack' AND c.enabled = 1 " +
    "ORDER BY CASE c.status WHEN 'connected' THEN 0 ELSE 1 END, c.updated_at DESC, c.id ASC " +
    "LIMIT 2",
  slackChannelConnection:
    "SELECT c.bot_user_id, c.status " +
    "FROM channel_connections c " +
    "WHERE c.platform = 'slack' AND c.enabled = 1 " +
    "ORDER BY CASE c.status WHEN 'connected' THEN 0 ELSE 1 END, c.updated_at DESC, c.id ASC " +
    "LIMIT 2",
});

let sqliteModulePromise = null;

async function getDatabaseSync() {
  if (!sqliteModulePromise) {
    sqliteModulePromise = import("node:sqlite")
      .then((mod) => (typeof mod?.DatabaseSync === "function" ? mod.DatabaseSync : null))
      .catch(() => null);
  }
  return sqliteModulePromise;
}

function sqlLiteral(value) {
  if (value === null || value === undefined) return "NULL";
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return `'${String(value).replace(/'/g, "''")}'`;
}

function interpolateSql(sql, params) {
  let idx = 0;
  return sql.replace(/\?/g, () => sqlLiteral(params[idx++]));
}

function execSqliteCli(dbPath, sql, { execFileFn = execFile, timeoutMs = 10000, env } = {}) {
  const childEnv = buildMinimalChildEnv(env);
  return new Promise((resolve, reject) => {
    execFileFn(
      "sqlite3",
      ["-readonly", "-json", dbPath, `PRAGMA query_only = ON; ${sql}`],
      { encoding: "utf8", timeout: timeoutMs, env: childEnv, windowsHide: true },
      (error, stdout) => {
        if (error) {
          reject(error);
          return;
        }
        resolve(String(stdout ?? ""));
      },
    );
  });
}

export async function queryReadOnlySqlite(dbPath, sql, params = [], options = {}) {
  const DatabaseSync = options.forceCli ? null : await getDatabaseSync();
  if (DatabaseSync) {
    let db;
    try {
      const target = dbPath === ":memory:" ? ":memory:" : path.resolve(dbPath);
      db = new DatabaseSync(target, { readOnly: target !== ":memory:" });
      db.exec("PRAGMA query_only = ON;");
      return db.prepare(sql).all(...params);
    } finally {
      try {
        db?.close();
      } catch {}
    }
  }
  const rendered = interpolateSql(sql, params);
  const raw = (await execSqliteCli(dbPath, rendered, {
    execFileFn: options.execFileFn || execFile,
    timeoutMs: options.timeoutMs ?? 10000,
    env: options.env,
  })).trim();
  if (!raw) return [];
  const parsed = JSON.parse(raw);
  return Array.isArray(parsed) ? parsed : [];
}

function extractSafeSessionConfig(raw) {
  if (!raw) return null;
  let parsed = raw;
  if (typeof raw === "string") {
    try {
      parsed = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  const model = parsed?.model;
  if (!model || typeof model !== "object" || Array.isArray(model)) return null;
  const modelId = String(model.modelId || "").trim();
  const provider = String(model.provider || "").trim();
  const thinkingLevel = String(model.thinkingLevel || "").trim();
  if (!modelId && !provider) return null;
  const safeModel = {};
  if (modelId) safeModel.modelId = modelId;
  if (provider) safeModel.provider = provider;
  if (thinkingLevel) safeModel.thinkingLevel = thinkingLevel;
  return { model: safeModel };
}

export function normalizeRoutine(row) {
  if (!row || typeof row !== "object") return null;
  return {
    id: String(row.id ?? ""),
    name: String(row.name ?? ""),
    status: String(row.status ?? ""),
    rrule: String(row.rrule ?? ""),
    nextRunAt: row.nextRunAt ?? row.next_run_at ?? "",
    channelId: String(row.channelId ?? row.channel_id ?? ""),
    sessionConfig: extractSafeSessionConfig(row.sessionConfig ?? row.session_config ?? null),
    runCount: Number(row.runCount ?? row.run_count ?? 0) || 0,
    lastRunAt: row.lastRunAt ?? row.last_run_at ?? null,
    lastRunStatus: String(row.lastRunStatus ?? row.last_run_status ?? ""),
  };
}

export function normalizeRun(row) {
  if (!row || typeof row !== "object") return null;
  return {
    id: String(row.id ?? ""),
    status: String(row.status ?? ""),
    createdAt: row.createdAt ?? row.created_at ?? null,
    updatedAt: row.updatedAt ?? row.updated_at ?? null,
  };
}

export function isOneOffRoutine(item) {
  if (item?.isOneOff) return true;
  const rrule = String(item?.rrule || "");
  return /(?:^|;|\r?\n)COUNT=1(?:\s*(?:;|\r?\n|$))/i.test(rrule);
}

export function countRoutines(routines) {
  let active = 0;
  let oneOff = 0;
  let paused = 0;
  for (const item of routines) {
    if (item?.status === "active") {
      active += 1;
      if (isOneOffRoutine(item)) oneOff += 1;
    } else if (item?.status === "paused") {
      paused += 1;
    }
  }
  return { active, regular: active - oneOff, oneOff, paused };
}

function formatClock(now, timeZone) {
  const ms = now instanceof Date ? now.getTime() : typeof now === "number" && Number.isFinite(now) ? now : Date.now();
  const baseOpts = { hour: "2-digit", minute: "2-digit", hourCycle: "h23" };
  let formatter;
  try {
    formatter = new Intl.DateTimeFormat("en-GB", timeZone ? { ...baseOpts, timeZone } : baseOpts);
  } catch {
    formatter = new Intl.DateTimeFormat("en-GB", baseOpts);
  }
  const parts = {};
  for (const p of formatter.formatToParts(ms)) {
    parts[p.type] = p.value;
  }
  return `${parts.hour}:${parts.minute}`;
}

function makeSafeDbError(code, message) {
  const err = new Error(message);
  err.code = code;
  return err;
}

export async function readRoutines(dbPath, options = {}) {
  const resolved = String(dbPath ?? "").trim();
  if (!resolved || !existsSync(resolved)) {
    return {
      ok: false,
      code: "db_not_found",
      message: "Aside routine database is not available on this machine.",
    };
  }
  try {
    let rows;
    try {
      rows = await queryReadOnlySqlite(resolved, ROUTINE_SQL_QUERIES.list, [], options);
    } catch {
      rows = await queryReadOnlySqlite(resolved, ROUTINE_SQL_QUERIES.listLegacy, [], options);
    }
    const routines = rows.map(normalizeRoutine).filter(Boolean);
    return {
      ok: true,
      measuredAt: formatClock(options.now, options.timeZone),
      counts: countRoutines(routines),
      routines,
    };
  } catch {
    return {
      ok: false,
      code: "db_unreadable",
      message: "Unable to read the local Aside routine database.",
    };
  }
}

export async function readRoutineById(id, dbPath, options = {}) {
  const resolved = String(dbPath ?? "").trim();
  const routineId = String(id ?? "").trim();
  if (!routineId) return null;
  if (!resolved || !existsSync(resolved)) {
    throw makeSafeDbError("db_not_found", "Aside routine database is not available on this machine.");
  }
  try {
    const rows = await queryReadOnlySqlite(resolved, ROUTINE_SQL_QUERIES.byId, [routineId], options);
    return rows[0] ? normalizeRoutine(rows[0]) : null;
  } catch {
    throw makeSafeDbError("db_unreadable", "Unable to read the local Aside routine database.");
  }
}

export async function readRoutineRuns(id, dbPath, options = {}) {
  const resolved = String(dbPath ?? "").trim();
  const routineId = String(id ?? "").trim();
  if (!routineId) return [];
  if (!resolved || !existsSync(resolved)) {
    throw makeSafeDbError("db_not_found", "Aside routine database is not available on this machine.");
  }
  const limit = Math.max(1, Math.min(100, Math.floor(Number(options.limit ?? 10) || 10)));
  try {
    const rows = await queryReadOnlySqlite(resolved, ROUTINE_SQL_QUERIES.runs, [routineId, limit], options);
    return rows.map(normalizeRun).filter(Boolean);
  } catch {
    throw makeSafeDbError("db_unreadable", "Unable to read the local Aside routine database.");
  }
}

function parseRequireMention(policyJson) {
  if (!policyJson) return true;
  try {
    const parsed = typeof policyJson === "string" ? JSON.parse(policyJson) : policyJson;
    const raw = parsed?.group?.requireMention;
    if (typeof raw === "boolean") return raw;
    if (raw === 0) return false;
    if (raw === 1) return true;
  } catch {}
  return true;
}

export async function readSlackChannelPolicy(dbPath, options = {}) {
  const resolved = String(dbPath ?? "").trim();
  if (!resolved || !existsSync(resolved)) return null;
  let rows = null;
  try {
    rows = await queryReadOnlySqlite(resolved, ROUTINE_SQL_QUERIES.slackChannelPolicy, [], options);
  } catch {
    try {
      rows = await queryReadOnlySqlite(resolved, ROUTINE_SQL_QUERIES.slackChannelConnection, [], options);
    } catch {
      return null;
    }
  }
  const row = Array.isArray(rows) ? rows[0] : null;
  if (!row) return null;
  return {
    botUserId: String(row.bot_user_id || "").trim(),
    status: String(row.status || "").trim(),
    requireMention: parseRequireMention(row.policy_json),
    multipleConnections: rows.length > 1,
  };
}
