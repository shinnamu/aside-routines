import os from "node:os";
import path from "node:path";

export const DEFAULT_LOCALE = "en";

const CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/;
const CHILD_ENV_ALLOWLIST = [
  "PATH",
  "HOME",
  "USERPROFILE",
  "SystemRoot",
  "TMPDIR",
  "TEMP",
  "TMP",
  "LC_ALL",
  "LANG",
];

export function buildMinimalChildEnv(baseEnv = process.env) {
  const clean = {};
  if (!baseEnv || typeof baseEnv !== "object") return clean;
  for (const key of CHILD_ENV_ALLOWLIST) {
    const value = baseEnv[key];
    if (value !== undefined && value !== "") {
      clean[key] = String(value);
    }
  }
  if (process.platform === "win32") {
    for (const [key, value] of Object.entries(baseEnv)) {
      if (value === undefined || value === "") continue;
      const upper = key.toUpperCase();
      if (upper === "PATH" && !clean.PATH) clean.PATH = String(value);
      if (upper === "SYSTEMROOT" && !clean.SystemRoot) clean.SystemRoot = String(value);
    }
  }
  return clean;
}

export function expandHome(value, homeDir = os.homedir()) {
  const raw = String(value ?? "").trim();
  if (!raw) return "";
  if (raw === "~") return homeDir;
  if (raw.startsWith("~/") || raw.startsWith("~\\")) return path.join(homeDir, raw.slice(2));
  return raw;
}

export function defaultStateDbPath(homeDir = os.homedir()) {
  return path.join(homeDir, ".aside", "u", "0", "state.db");
}

export function defaultStateDir(homeDir = os.homedir()) {
  return path.join(homeDir, ".local", "state", "aside-routines");
}

export function normalizeLocale(value) {
  const raw = String(value ?? "").trim().toLowerCase();
  return raw.startsWith("ko") ? "ko" : DEFAULT_LOCALE;
}

export function isBotTokenFormat(token) {
  const raw = String(token ?? "");
  return !CONTROL_CHAR_RE.test(raw) && /^xoxb-[A-Za-z0-9-]+$/.test(raw.trim());
}

export function isAppTokenFormat(token) {
  const raw = String(token ?? "");
  return !CONTROL_CHAR_RE.test(raw) && /^xapp-[A-Za-z0-9-]+$/.test(raw.trim());
}

export function isUserTokenFormat(token) {
  const raw = String(token ?? "");
  return !CONTROL_CHAR_RE.test(raw) && /^xoxp-[A-Za-z0-9-]+$/.test(raw.trim());
}

export function isSlackUserId(value) {
  return /^[UW][A-Z0-9]{6,}$/.test(String(value ?? "").trim());
}

export function isSlackChannelId(value) {
  return /^[CG][A-Z0-9]+$/.test(String(value ?? "").trim());
}

export function isOwner(user, ownerId) {
  const expected = String(ownerId ?? "").trim();
  const actual = String(user ?? "").trim();
  return Boolean(expected) && actual === expected;
}

export function actorId(payload = {}) {
  if (!payload || typeof payload !== "object") return "";
  if (typeof payload.user === "string") return payload.user.trim();
  return String(payload.user?.id || payload.user_id || payload.user?.user_id || "").trim();
}

export function parsePositiveInt(value) {
  if (value === undefined || value === null || value === "") return undefined;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 1) return undefined;
  return Math.floor(parsed);
}

export function loadConfig(env = process.env, overrides = {}, deps = {}) {
  const homeDir = deps.homeDir || os.homedir();
  const stateDbRaw = overrides.stateDbPath ?? env.ASIDE_STATE_DB;
  const stateDirRaw = overrides.stateDir ?? env.ASIDE_ROUTINES_STATE_DIR;
  const timeZoneRaw = String(overrides.timeZone ?? env.ASIDE_ROUTINES_TIMEZONE ?? "").trim();

  return {
    botToken: String(overrides.botToken ?? env.SLACK_BOT_TOKEN ?? "").trim(),
    appToken: String(overrides.appToken ?? env.SLACK_APP_TOKEN ?? "").trim(),
    ownerId: String(overrides.ownerId ?? env.SLACK_OWNER_ID ?? "").trim(),
    userToken: String(overrides.userToken ?? env.SLACK_USER_TOKEN ?? "").trim(),
    asideSlackBotId: String(overrides.asideSlackBotId ?? env.ASIDE_SLACK_BOT_ID ?? "").trim(),
    stateDbPath: stateDbRaw ? expandHome(stateDbRaw, homeDir) : defaultStateDbPath(homeDir),
    stateDir: stateDirRaw ? expandHome(stateDirRaw, homeDir) : defaultStateDir(homeDir),
    locale: normalizeLocale(overrides.locale ?? env.ASIDE_ROUTINES_LOCALE ?? DEFAULT_LOCALE),
    timeZone: timeZoneRaw || undefined,
    wsIdleTimeoutMs: parsePositiveInt(overrides.wsIdleTimeoutMs ?? env.SLACK_WS_IDLE_TIMEOUT_MS),
  };
}

export function parseCliArgs(argv = []) {
  const flags = {};
  const positionals = [];
  const valueFlags = new Set([
    "thread",
    "mention",
    "buttons",
    "body",
    "name",
    "display-name",
    "state-db",
    "state-dir",
    "locale",
    "timezone",
  ]);
  const boolFlags = new Set([
    "help",
    "version",
    "dry-run",
    "json",
    "auto-buttons",
  ]);

  let i = 0;
  while (i < argv.length) {
    const arg = argv[i];
    if (arg === "--") {
      positionals.push(...argv.slice(i + 1));
      break;
    }
    if (arg === "-h") {
      flags.help = true;
      i += 1;
      continue;
    }
    if (arg === "-v") {
      flags.version = true;
      i += 1;
      continue;
    }
    if (arg.startsWith("--")) {
      const eq = arg.indexOf("=");
      const name = eq === -1 ? arg.slice(2) : arg.slice(2, eq);
      if (boolFlags.has(name)) {
        flags[name] = eq === -1 ? true : arg.slice(eq + 1) !== "false";
        i += 1;
        continue;
      }
      if (valueFlags.has(name)) {
        if (eq !== -1) {
          flags[name] = arg.slice(eq + 1);
          i += 1;
          continue;
        }
        if (i + 1 >= argv.length) {
          return { error: `missing value for --${name}`, command: "", positionals, flags };
        }
        const nextVal = argv[i + 1];
        if (/^-[A-Za-z-]/.test(nextVal)) {
          return { error: `missing value for --${name} before ${nextVal}`, command: "", positionals, flags };
        }
        flags[name] = nextVal;
        i += 2;
        continue;
      }
      return { error: `unknown option: --${name}`, command: "", positionals, flags };
    }
    positionals.push(arg);
    i += 1;
  }

  const [command = "", ...rest] = positionals;
  return { error: "", command, positionals: rest, flags };
}
