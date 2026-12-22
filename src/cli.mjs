import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildPostBlocks } from "./blocks.mjs";
import {
  isAppTokenFormat,
  isBotTokenFormat,
  isSlackChannelId,
  isSlackUserId,
  isUserTokenFormat,
  loadConfig,
  parseCliArgs,
} from "./config.mjs";
import { composePost } from "./post.mjs";
import { createReceiver } from "./receiver.mjs";
import { api, errorLine, scrubSecrets, verifyAuthIdentity } from "./slack.mjs";
import { readRoutines, readSlackChannelPolicy } from "./store.mjs";

const PKG_ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const YAML_PLAIN_SAFE_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const YAML_RESERVED_RE = /^(?:true|false|null|yes|no|on|off|y|n|~|\d+(?:\.\d+)?)$/i;

function readPackageVersion() {
  try {
    const pkg = JSON.parse(readFileSync(path.join(PKG_ROOT, "package.json"), "utf8"));
    return String(pkg.version || "0.1.0");
  } catch {
    return "0.1.0";
  }
}

function encodeYamlScalar(value) {
  const clean = String(value ?? "").replace(/[\r\n]+/g, " ").trim();
  if (!clean) return "";
  if (YAML_PLAIN_SAFE_RE.test(clean) && !YAML_RESERVED_RE.test(clean)) return clean;
  return JSON.stringify(clean);
}

function isValidTimeZone(timeZone) {
  if (!timeZone) return true;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone });
    return true;
  } catch {
    return false;
  }
}

const HELP_TEXT = `aside-routines

Usage:
  aside-routines serve [--state-db <path>] [--state-dir <dir>] [--locale <en|ko>] [--timezone <iana>]
  aside-routines post <channel> [--thread <ts>] [--mention <reason>] [--buttons <spec|auto>] [--auto-buttons] [--body <text>] [--dry-run] [--json]
  aside-routines check [--state-db <path>] [--timezone <iana>] [--json]
  aside-routines manifest [--name <app-name>] [--display-name <bot-name>]
  aside-routines --help | --version

Environment:
  SLACK_BOT_TOKEN            Required bot token (xoxb-..., chat:write) for posting and App Home
  SLACK_APP_TOKEN            Required app-level token (xapp-..., connections:write) for Socket Mode
  SLACK_USER_TOKEN           Required owner user token (xoxp-..., chat:write) to post button replies in thread
  SLACK_OWNER_ID             Required owner Slack user ID (U... or W..., fail-closed)
  ASIDE_STATE_DB             Optional path to Aside state.db (read-only, default ~/.aside/u/0/state.db)
  ASIDE_ROUTINES_STATE_DIR   Optional directory for click deduplication state (default ~/.local/state/aside-routines)
  ASIDE_SLACK_BOT_ID         Optional fallback Aside Slack bot user ID when requireMention is enabled
  ASIDE_ROUTINES_LOCALE      UI locale for App Home and collapsed cards: en (default) or ko (thread replies stay English)
  ASIDE_ROUTINES_TIMEZONE    Optional IANA timezone for App Home schedule display
  SLACK_WS_IDLE_TIMEOUT_MS   Optional positive integer WebSocket idle watchdog timeout in ms
`;

export function renderManifestText({ name = "", displayName = "", templateText } = {}) {
  let content = typeof templateText === "string"
    ? templateText
    : readFileSync(path.join(PKG_ROOT, "apps", "routines.yaml"), "utf8");
  const encodedName = encodeYamlScalar(name);
  if (encodedName) {
    content = content.replace(/^(\s*name:\s*)[^\r\n]*/m, (_match, prefix) => `${prefix}${encodedName}`);
  }
  const encodedDisplay = encodeYamlScalar(displayName);
  if (encodedDisplay) {
    content = content.replace(/^(\s*display_name:\s*)[^\r\n]*/m, (_match, prefix) => `${prefix}${encodedDisplay}`);
  }
  return content;
}

async function runCheck(config, flags, deps) {
  const stdout = deps.stdout || process.stdout;
  const apiFn = deps.apiFn || api;
  const readRoutinesFn = deps.readRoutinesFn || readRoutines;
  const readSlackChannelPolicyFn = deps.readSlackChannelPolicyFn || readSlackChannelPolicy;
  const nodeMajor = Number((deps.nodeVersion || process.versions.node).split(".")[0]) || 0;
  const tzOk = isValidTimeZone(config.timeZone);
  const routines = await readRoutinesFn(config.stateDbPath, { timeZone: tzOk ? config.timeZone : undefined });
  const channelPolicy = await readSlackChannelPolicyFn(config.stateDbPath);
  const fallbackBotOk = !config.asideSlackBotId || isSlackUserId(config.asideSlackBotId);

  const botFormatOk = isBotTokenFormat(config.botToken);
  const appFormatOk = isAppTokenFormat(config.appToken);
  const userFormatOk = isUserTokenFormat(config.userToken);
  const ownerFormatOk = isSlackUserId(config.ownerId);

  let authCheck;
  if (botFormatOk && userFormatOk && ownerFormatOk) {
    const authRes = await verifyAuthIdentity({
      botToken: config.botToken,
      userToken: config.userToken,
      ownerId: config.ownerId,
      apiFn,
    });
    authCheck = {
      name: "slack_auth_identity",
      required: true,
      ok: authRes.ok,
      detail: authRes.detail,
    };
  } else {
    authCheck = {
      name: "slack_auth_identity",
      required: true,
      ok: false,
      detail: "skipped (valid SLACK_BOT_TOKEN, SLACK_USER_TOKEN, and SLACK_OWNER_ID required)",
    };
  }

  const effectiveBotId = Boolean(channelPolicy?.botUserId || (config.asideSlackBotId && fallbackBotOk));
  const mentionReady = channelPolicy
    ? (channelPolicy.requireMention === false || effectiveBotId) && fallbackBotOk
    : Boolean(config.asideSlackBotId && fallbackBotOk);

  let connectionDetail;
  if (channelPolicy) {
    const parts = [
      channelPolicy.status || "enabled",
      `requireMention=${channelPolicy.requireMention}`,
      `bot_id=${channelPolicy.botUserId ? "present" : "unset"}`,
    ];
    if (channelPolicy.requireMention !== false && !effectiveBotId) {
      parts.push("set ASIDE_SLACK_BOT_ID to enable @mention");
    }
    if (channelPolicy.multipleConnections) {
      parts.push("multiple enabled Slack connections detected");
    }
    if (!fallbackBotOk) {
      parts.push("unexpected ASIDE_SLACK_BOT_ID format");
    }
    connectionDetail = parts.join("; ");
  } else if (config.asideSlackBotId) {
    connectionDetail = fallbackBotOk
      ? "fallback ASIDE_SLACK_BOT_ID configured (requireMention=true)"
      : "unexpected ASIDE_SLACK_BOT_ID format";
  } else {
    connectionDetail = "not found in state.db (optional; set ASIDE_SLACK_BOT_ID if Aside requires @mention)";
  }

  const checks = [
    {
      name: "node_version",
      required: true,
      ok: nodeMajor >= 20,
      detail: `node ${deps.nodeVersion || process.versions.node}`,
    },
    {
      name: "slack_bot_token",
      required: true,
      ok: botFormatOk,
      detail: config.botToken ? (botFormatOk ? "format ok (xoxb-...)" : "invalid token format") : "missing",
    },
    {
      name: "slack_app_token",
      required: true,
      ok: appFormatOk,
      detail: config.appToken ? (appFormatOk ? "format ok (xapp-...)" : "invalid token format") : "missing",
    },
    {
      name: "slack_user_token",
      required: true,
      ok: userFormatOk,
      detail: config.userToken ? (userFormatOk ? "format ok (xoxp-...)" : "invalid token format") : "missing",
    },
    {
      name: "slack_owner_id",
      required: true,
      ok: ownerFormatOk,
      detail: config.ownerId ? (ownerFormatOk ? "format ok" : "unexpected user id format") : "missing (fail-closed)",
    },
    authCheck,
    {
      name: "aside_state_db",
      required: true,
      ok: Boolean(routines.ok),
      detail: routines.ok
        ? `read-only ok (${routines.counts.active} active, ${routines.counts.paused} paused)`
        : routines.message,
    },
    ...(config.timeZone
      ? [
          {
            name: "timezone",
            required: true,
            ok: tzOk,
            detail: tzOk ? config.timeZone : "invalid IANA timezone",
          },
        ]
      : []),
    {
      name: "aside_slack_connection",
      required: false,
      ok: mentionReady,
      detail: connectionDetail,
    },
  ];

  const ok = checks.filter((item) => item.required).every((item) => item.ok);
  const report = {
    ok,
    version: readPackageVersion(),
    checks,
    routines: routines.ok ? routines.counts : null,
    slackChannel: channelPolicy
      ? {
          configured: true,
          status: channelPolicy.status || "enabled",
          hasBotUserId: Boolean(channelPolicy.botUserId),
          requireMention: channelPolicy.requireMention,
          multipleConnections: Boolean(channelPolicy.multipleConnections),
        }
      : {
          configured: false,
          status: "not_found",
          hasBotUserId: Boolean(config.asideSlackBotId && fallbackBotOk),
          requireMention: true,
          multipleConnections: false,
        },
  };

  if (flags.json) {
    stdout.write(JSON.stringify(report, null, 2) + "\n");
  } else {
    for (const item of checks) {
      const marker = item.ok ? "ok" : (item.required ? "fail" : "warn");
      stdout.write(`[${marker}] ${item.name}: ${item.detail}\n`);
    }
  }
  return ok ? 0 : 1;
}

async function runPost(config, positionals, flags, deps) {
  const stdout = deps.stdout || process.stdout;
  const stderr = deps.stderr || process.stderr;
  const apiFn = deps.apiFn || api;
  const channel = String(positionals[0] || "").trim();
  if (!channel) {
    stderr.write("post: channel ID is required\n");
    return 2;
  }
  if (!isSlackChannelId(channel)) {
    stderr.write("post: channel must be a Slack channel ID (C... or G...); DMs are not supported\n");
    return 2;
  }

  let body = flags.body !== undefined ? String(flags.body) : "";
  if (!body) {
    if (typeof deps.readStdin === "function") {
      body = String(await deps.readStdin());
    } else if (!process.stdin.isTTY) {
      body = readFileSync(0, "utf8");
    }
  }
  if (!body.trim()) {
    stderr.write("post: message body is empty (provide --body or pipe stdin)\n");
    return 2;
  }

  let post;
  try {
    post = composePost(
      {
        root: body,
        buttons: flags.buttons,
        autoButtons: Boolean(flags["auto-buttons"]),
        mention: flags.mention || "",
      },
      {
        isThreadReply: Boolean(flags.thread),
      },
    );
  } catch (error) {
    stderr.write(`post: ${errorLine(error)}\n`);
    return 2;
  }

  const mentionReason = String(flags.mention || "").trim();
  if (mentionReason && !config.ownerId) {
    stderr.write("post: SLACK_OWNER_ID is required when --mention is set\n");
    return 2;
  }

  let rendered;
  try {
    rendered = buildPostBlocks(post, {
      mentionUserId: mentionReason ? config.ownerId : "",
      mentionReason,
    });
  } catch (error) {
    stderr.write(`post: ${errorLine(error)}\n`);
    return 2;
  }

  const rootPayload = {
    channel,
    text: rendered.text,
    blocks: rendered.blocks,
    ...(flags.thread ? { thread_ts: String(flags.thread) } : {}),
  };

  if (flags["dry-run"]) {
    stdout.write(
      JSON.stringify(
        {
          dryRun: true,
          root: rootPayload,
          replies: rendered.replies,
          layout: post.layout,
          warnings: post.warnings,
        },
        null,
        2,
      ) + "\n",
    );
    return 0;
  }

  if (!config.botToken) {
    stderr.write("post: SLACK_BOT_TOKEN is required (or use --dry-run)\n");
    return 2;
  }
  if (!isBotTokenFormat(config.botToken)) {
    stderr.write("post: SLACK_BOT_TOKEN has invalid format\n");
    return 2;
  }

  for (const warning of post.warnings) {
    stderr.write(`post: warning (${warning.code}): ${warning.message}\n`);
  }

  let rootRes;
  try {
    rootRes = await apiFn("chat.postMessage", config.botToken, rootPayload);
  } catch (error) {
    stderr.write(`post: chat.postMessage failed (${errorLine(error)})\n`);
    return 1;
  }
  if (!rootRes?.ok || !rootRes.ts) {
    stderr.write(`post: chat.postMessage failed (${errorLine(rootRes?.error || "unknown")})\n`);
    return 1;
  }

  const threadTs = flags.thread || rootRes.ts;
  const replyTsList = [];
  for (let i = 0; i < rendered.replies.length; i += 1) {
    const reply = rendered.replies[i];
    let replyRes;
    try {
      replyRes = await apiFn("chat.postMessage", config.botToken, {
        channel,
        thread_ts: threadTs,
        text: reply.text,
        blocks: reply.blocks,
      });
    } catch (error) {
      replyRes = { ok: false, error: errorLine(error) };
    }
    if (!replyRes?.ok) {
      const errText = errorLine(replyRes?.error || "unknown");
      const partialReport = {
        ok: false,
        partial: true,
        channel,
        ts: rootRes.ts,
        threadTs,
        replies: replyTsList,
        failedReplyIndex: i + 1,
        totalReplies: rendered.replies.length,
        error: errText,
      };
      if (flags.json) {
        stdout.write(JSON.stringify(partialReport) + "\n");
      }
      stderr.write(`post: thread reply ${i + 1}/${rendered.replies.length} failed (${errText}); root posted at ${channel} ${rootRes.ts}\n`);
      return 1;
    }
    replyTsList.push(replyRes.ts || "");
  }

  if (flags.json) {
    stdout.write(JSON.stringify({ ok: true, channel, ts: rootRes.ts, replies: replyTsList, warnings: post.warnings }) + "\n");
  } else {
    stdout.write(`${channel} ${rootRes.ts}\n`);
  }
  return 0;
}

export async function runCli(argv = [], env = process.env, deps = {}) {
  const stdout = deps.stdout || process.stdout;
  const stderr = deps.stderr || process.stderr;
  try {
    const parsed = parseCliArgs(argv);

    if (parsed.error) {
      stderr.write(`error: ${scrubSecrets(parsed.error)}\n`);
      return 2;
    }
    if (parsed.flags.version || parsed.command === "version") {
      stdout.write(`${readPackageVersion()}\n`);
      return 0;
    }
    if (parsed.flags.help || !parsed.command || parsed.command === "help") {
      stdout.write(HELP_TEXT);
      return 0;
    }

    const config = loadConfig(env, {
      ...(parsed.flags["state-db"] ? { stateDbPath: parsed.flags["state-db"] } : {}),
      ...(parsed.flags["state-dir"] ? { stateDir: parsed.flags["state-dir"] } : {}),
      ...(parsed.flags.locale ? { locale: parsed.flags.locale } : {}),
      ...(parsed.flags.timezone ? { timeZone: parsed.flags.timezone } : {}),
    });

    if (parsed.command === "manifest") {
      stdout.write(
        renderManifestText({
          name: parsed.flags.name,
          displayName: parsed.flags["display-name"],
        }),
      );
      return 0;
    }

    if (parsed.command === "check") {
      return await runCheck(config, parsed.flags, deps);
    }

    if (parsed.command === "post") {
      return await runPost(config, parsed.positionals, parsed.flags, deps);
    }

    if (parsed.command === "serve") {
      const missing = [];
      if (!config.botToken) missing.push("SLACK_BOT_TOKEN is required");
      else if (!isBotTokenFormat(config.botToken)) missing.push("SLACK_BOT_TOKEN has invalid format");
      if (!config.appToken) missing.push("SLACK_APP_TOKEN is required");
      else if (!isAppTokenFormat(config.appToken)) missing.push("SLACK_APP_TOKEN has invalid format");
      if (!config.userToken) missing.push("SLACK_USER_TOKEN is required");
      else if (!isUserTokenFormat(config.userToken)) missing.push("SLACK_USER_TOKEN has invalid format");
      if (!config.ownerId) missing.push("SLACK_OWNER_ID is required (fail-closed)");
      else if (!isSlackUserId(config.ownerId)) missing.push("SLACK_OWNER_ID has invalid format");
      if (missing.length) {
        stderr.write(`serve: ${missing.join("; ")}\n`);
        return 2;
      }
      const receiver = createReceiver(config, deps);
      try {
        const authRes = await receiver.verifyAuth();
        if (!authRes.ok) {
          stderr.write(`serve: ${errorLine(authRes.detail || authRes.reason || "auth.test failed")}\n`);
          return 2;
        }
        const handle = receiver.start({ signal: deps.signal });
        if (typeof deps.onServe === "function") {
          await deps.onServe(handle, config, receiver);
        }
        return 0;
      } catch (error) {
        stderr.write(`serve: ${errorLine(error)}\n`);
        return 2;
      }
    }

    stderr.write(`unknown command: ${scrubSecrets(parsed.command)}\n`);
    return 2;
  } catch (error) {
    stderr.write(`error: ${errorLine(error)}\n`);
    return 1;
  }
}
