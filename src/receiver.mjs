import { buildCollapsedMessage } from "./blocks.mjs";
import {
  actorId,
  isAppTokenFormat,
  isBotTokenFormat,
  isOwner,
  isSlackChannelId,
  isSlackUserId,
  isUserTokenFormat,
} from "./config.mjs";
import { createClickStore, deliverSelection } from "./deliver.mjs";
import { buildRoutineDetailsModal, buildRoutineHistoryModal, buildRoutinesHomeView } from "./home.mjs";
import { api, connectSocketMode, errorLine, scrubSecrets, verifyAuthIdentity } from "./slack.mjs";
import { readRoutineById, readRoutineRuns, readRoutines, readSlackChannelPolicy } from "./store.mjs";

const DEFAULT_UPDATE_RETRY_DELAYS_MS = [150, 400];
const NON_RETRYABLE_UPDATE_ERRORS = new Set([
  "message_not_found",
  "channel_not_found",
  "cant_update_message",
  "invalid_auth",
  "not_authed",
  "account_inactive",
  "token_revoked",
]);

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function defaultLog(event, detail = "") {
  const now = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  const stamp = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;
  console.log(`${stamp} ${event}${detail ? ` ${scrubSecrets(detail)}` : ""}`);
}

function resolveClickTime(action, nowFn) {
  const raw = String(action?.action_ts || "").trim();
  if (/^\d+(?:\.\d+)?$/.test(raw)) {
    const sec = Number(raw);
    if (Number.isFinite(sec) && sec > 0) {
      return new Date(Math.floor(sec * 1000));
    }
  }
  const now = nowFn();
  return now instanceof Date ? now : new Date(now);
}

function findVerifiedChoiceButton(message, action) {
  const actionId = String(action?.action_id || "").trim();
  if (!actionId.startsWith("choice_")) return null;
  const blocks = Array.isArray(message?.blocks) ? message.blocks : [];
  for (const block of blocks) {
    if (block?.type !== "actions" || !Array.isArray(block.elements)) continue;
    for (const el of block.elements) {
      if (el?.type !== "button") continue;
      if (String(el.action_id || "").trim() !== actionId) continue;
      const blockLabel = String(el?.text?.text || "").trim();
      if (!blockLabel) return null;
      const actionLabel = String(action?.text?.text || "").trim();
      if (actionLabel && actionLabel !== blockLabel) return null;
      return { actionId, label: blockLabel };
    }
  }
  return null;
}

function freezeSelectionSnapshot(event) {
  const delivery = event.delivery && typeof event.delivery === "object"
    ? Object.freeze({ ...event.delivery })
    : event.delivery;
  const update = event.update && typeof event.update === "object"
    ? Object.freeze({ ...event.update })
    : event.update;
  const selectedAt = event.selectedAt instanceof Date
    ? new Date(event.selectedAt.getTime())
    : event.selectedAt;
  return Object.freeze({
    ...event,
    selectedAt,
    delivery,
    update,
  });
}

function payloadTeamId(payload) {
  if (!payload || typeof payload !== "object") return "";
  return String(
    payload.team?.id ||
    payload.user?.team_id ||
    payload.team_id ||
    payload.authorizations?.[0]?.team_id ||
    "",
  ).trim();
}

export function createReceiver(config, extensions = {}) {
  const apiFn = extensions.apiFn || api;
  const logFn = extensions.logFn || defaultLog;
  const nowFn = extensions.nowFn || (() => new Date());
  const readRoutinesFn = extensions.readRoutinesFn || ((dbPath, opts) => readRoutines(dbPath, opts));
  const readRoutineByIdFn = extensions.readRoutineByIdFn || ((id, dbPath) => readRoutineById(id, dbPath));
  const readRoutineRunsFn = extensions.readRoutineRunsFn || ((id, dbPath, opts) => readRoutineRuns(id, dbPath, opts));
  const readChannelPolicyFn = extensions.readChannelPolicyFn || ((dbPath) => readSlackChannelPolicy(dbPath));
  const deliverFn = extensions.deliverFn || deliverSelection;
  const clickStore = extensions.clickStore || createClickStore({ stateDir: config.stateDir || "" });
  const onSelection = typeof extensions.onSelection === "function" ? extensions.onSelection : null;
  const homeBlocks = typeof extensions.homeBlocks === "function" ? extensions.homeBlocks : null;
  const resolveChannel = typeof extensions.resolveChannel === "function" ? extensions.resolveChannel : undefined;
  const resolveName = typeof extensions.resolveName === "function" ? extensions.resolveName : undefined;
  const resolveAsideLink = typeof extensions.resolveAsideLink === "function" ? extensions.resolveAsideLink : null;
  const retryDelays = Array.isArray(extensions.updateRetryDelaysMs)
    ? extensions.updateRetryDelaysMs
    : DEFAULT_UPDATE_RETRY_DELAYS_MS;
  let verifiedTeamId = String(extensions.teamId ?? config.teamId ?? "").trim();

  function isAllowedTeam(teamId) {
    if (!verifiedTeamId) return true;
    return Boolean(teamId) && teamId === verifiedTeamId;
  }

  async function verifyAuth() {
    const result = await verifyAuthIdentity({
      botToken: config.botToken,
      userToken: config.userToken,
      ownerId: config.ownerId,
      apiFn,
    });
    if (result.ok && result.teamId) {
      verifiedTeamId = result.teamId;
    }
    return result;
  }

  async function notifySelection(event) {
    if (!onSelection) return;
    try {
      await onSelection(freezeSelectionSnapshot(event));
    } catch (error) {
      logFn("error", `onSelection ${errorLine(error)}`);
    }
  }

  async function updateCardWithRetry(channel, ts, collapsed) {
    let lastResponse = null;
    const totalAttempts = retryDelays.length + 1;
    let attemptsUsed = 0;
    for (let attempt = 0; attempt < totalAttempts; attempt += 1) {
      attemptsUsed = attempt + 1;
      try {
        lastResponse = await apiFn("chat.update", config.botToken, {
          channel,
          ts,
          text: collapsed.text,
          blocks: collapsed.blocks,
        });
      } catch (error) {
        lastResponse = { ok: false, error: errorLine(error) };
      }
      if (lastResponse?.ok) {
        return { ok: true, response: lastResponse, attempts: attemptsUsed };
      }
      if (NON_RETRYABLE_UPDATE_ERRORS.has(String(lastResponse?.error || ""))) {
        break;
      }
      if (attempt < retryDelays.length) {
        const delay = retryDelays[attempt];
        if (delay > 0) await sleep(delay);
      }
    }
    return { ok: false, response: lastResponse, attempts: attemptsUsed };
  }

  async function resolveHomeAsideLink(teamId) {
    if (resolveAsideLink) {
      try {
        return String((await resolveAsideLink({ teamId })) ?? "").trim();
      } catch {
        return "";
      }
    }
    let asideBotId = isSlackUserId(config.asideSlackBotId) ? String(config.asideSlackBotId).trim() : "";
    if (!asideBotId && config.stateDbPath) {
      try {
        const policy = await readChannelPolicyFn(config.stateDbPath);
        if (isSlackUserId(policy?.botUserId)) asideBotId = String(policy.botUserId).trim();
      } catch {}
    }
    if (/^[TE][A-Z0-9]+$/.test(teamId) && asideBotId) {
      return `slack://user?team=${teamId}&id=${asideBotId}`;
    }
    return "";
  }

  async function publishHome(userId, page = 1, incomingTeamId = "") {
    if (!isOwner(userId, config.ownerId)) {
      logFn("ignore", "publishHome unauthorized");
      return { ok: false, ignored: true, reason: "unauthorized" };
    }
    if (!config.botToken) return { ok: false, reason: "missing_config" };
    const now = nowFn();
    const payload = await readRoutinesFn(config.stateDbPath, { now, timeZone: config.timeZone });
    let extraBlocks = [];
    if (homeBlocks) {
      try {
        const custom = await homeBlocks({
          ok: Boolean(payload?.ok),
          counts: payload?.counts || null,
          routines: payload?.routines || [],
          locale: config.locale,
          timeZone: config.timeZone,
          now,
          page,
        });
        if (Array.isArray(custom)) extraBlocks = custom;
      } catch (error) {
        logFn("error", `homeBlocks ${errorLine(error)}`);
      }
    }
    const asideLink = await resolveHomeAsideLink(verifiedTeamId || incomingTeamId);
    const view = buildRoutinesHomeView(payload, {
      locale: config.locale,
      now,
      timeZone: config.timeZone,
      page,
      pageSize: extensions.pageSize,
      extraBlocks,
      resolveChannel,
      resolveName,
      asideLink,
    });
    const res = await apiFn("views.publish", config.botToken, { user_id: userId, view });
    logFn("home", res?.ok ? `published page=${page}` : `views.publish ${errorLine(res?.error || "failed")}`);
    return { ok: Boolean(res?.ok), view, response: res };
  }

  async function handleHomeOpened(event, envelopePayload = null) {
    const incomingTeam = payloadTeamId(envelopePayload) || payloadTeamId(event);
    if (!isAllowedTeam(incomingTeam)) {
      logFn("ignore", "app_home_opened team_mismatch");
      return { ok: false, ignored: true, reason: "team_mismatch" };
    }
    const user = actorId(event);
    if (!isOwner(user, config.ownerId)) {
      logFn("ignore", "app_home_opened unauthorized");
      return { ok: false, ignored: true, reason: "unauthorized" };
    }
    if (event?.tab !== "home") {
      return { ok: false, ignored: true, reason: "non_home_tab" };
    }
    return publishHome(user, 1, incomingTeam);
  }

  async function handleRoutineMenu(payload, action) {
    const selected = String(action?.selected_option?.value || "");
    const sep = selected.indexOf(":");
    const kind = sep > 0 ? selected.slice(0, sep) : "";
    const routineId = sep > 0 ? selected.slice(sep + 1) : "";
    if (!routineId || !payload?.trigger_id || !config.botToken) {
      return { ok: false, ignored: true, reason: "invalid_menu" };
    }
    if (kind !== "details" && kind !== "history") {
      return { ok: false, ignored: true, reason: "unsupported_menu" };
    }
    let routine = null;
    let runs = [];
    let dbError = null;
    try {
      routine = await readRoutineByIdFn(routineId, config.stateDbPath);
      if (kind === "history") {
        runs = await readRoutineRunsFn(routineId, config.stateDbPath, { limit: 15 });
      }
    } catch (error) {
      dbError = { code: error?.code || "db_unreadable" };
    }
    const modalOptions = {
      locale: config.locale,
      now: nowFn(),
      timeZone: config.timeZone,
      resolveChannel,
      resolveName,
      ...(dbError ? { error: dbError } : {}),
    };
    const view = kind === "history"
      ? buildRoutineHistoryModal(routine, runs, modalOptions)
      : buildRoutineDetailsModal(routine, modalOptions);
    const res = await apiFn("views.open", config.botToken, { trigger_id: payload.trigger_id, view });
    logFn("modal", res?.ok ? `opened ${kind}` : `views.open ${errorLine(res?.error || "failed")}`);
    return { ok: Boolean(res?.ok), kind, view, response: res };
  }

  async function handleChoiceClick(payload, action) {
    const message = payload?.message || {};
    const channel = String(payload?.channel?.id || payload?.container?.channel_id || "").trim();
    const ts = String(message.ts || payload?.container?.message_ts || "").trim();
    const thread = String(message.thread_ts || ts).trim();
    if (!channel || !ts) {
      logFn("error", "block_actions choice missing target");
      return { ok: false, reason: "missing_target" };
    }
    if (
      payload?.channel?.is_mpim === true ||
      payload?.channel?.is_im === true ||
      payload?.container?.is_mpim === true ||
      payload?.container?.is_im === true ||
      !isSlackChannelId(channel)
    ) {
      logFn("ignore", "unsupported channel");
      return { ok: false, ignored: true, reason: "unsupported_channel" };
    }
    if (!config.botToken) {
      logFn("error", "SLACK_BOT_TOKEN missing");
      return { ok: false, reason: "missing_bot_token" };
    }

    const verified = findVerifiedChoiceButton(message, action);
    if (!verified) {
      logFn("ignore", "unverified choice button");
      return { ok: false, ignored: true, reason: "invalid_choice_button" };
    }

    const selectedAt = resolveClickTime(action, nowFn);
    const displayLabel = verified.label;
    const admission = await clickStore.admit({
      channel,
      ts,
      triggerId: String(payload?.trigger_id || ""),
      selectedLabel: displayLabel,
      selectedAt: selectedAt.getTime(),
    });
    if (!admission.ok) {
      if (admission.reason === "store_error") {
        logFn("error", `click store unavailable (${admission.error || "store_error"})`);
        return { ok: false, reason: "store_error", error: admission.error || "store_error" };
      }
      logFn("ignore", `duplicate click (${admission.reason})`);
      return { ok: false, ignored: true, reason: admission.reason };
    }

    const user = actorId(payload);
    if (admission.mode === "repair_card") {
      const saved = admission.record || {};
      const repairLabel = saved.selectedLabel || displayLabel;
      const repairTime = new Date(saved.selectedAt || selectedAt.getTime());
      const repairPhase = saved.phase || "uncertain";
      const delivery = {
        ok: repairPhase === "posted" || repairPhase === "queued",
        status: repairPhase,
        via: saved.via || "",
      };
      const collapsed = buildCollapsedMessage(message, {
        label: repairLabel,
        now: repairTime,
        delivery,
        locale: config.locale,
      });
      const updateResult = await updateCardWithRetry(channel, ts, collapsed);
      if (updateResult.ok) {
        const marked = await clickStore.markCardUpdated(admission.cardKey, true);
        if (!marked.ok) {
          logFn("error", `click store markCardUpdated failed (${marked.error || marked.reason || "store_error"})`);
        }
      }
      logFn(
        updateResult.ok ? "update" : "error",
        updateResult.ok ? "repaired" : `chat.update repair ${errorLine(updateResult.response?.error || "failed")}`,
      );
      return {
        ok: updateResult.ok,
        kind: "choice",
        repaired: true,
        cardUpdated: updateResult.ok,
        updateAttempts: updateResult.attempts,
        delivery,
        collapsed,
        update: updateResult.response,
        ...(updateResult.ok ? {} : { reason: "card_update_failed" }),
      };
    }

    const delivery = await deliverFn(
      {
        channel,
        ts,
        thread,
        action: verified.actionId,
        label: displayLabel,
        displayLabel,
        user,
        text: String(message.text || ""),
      },
      {
        stateDbPath: config.stateDbPath,
        stateDir: config.stateDir,
        userToken: config.userToken,
        asideSlackBotId: config.asideSlackBotId,
        apiFn,
        readChannelPolicyFn: extensions.readChannelPolicyFn,
      },
    );

    const outcomeSaved = await clickStore.recordOutcome(admission.cardKey, {
      phase: delivery.status,
      via: delivery.via || "",
      selectedLabel: displayLabel,
      selectedAt: selectedAt.getTime(),
      cardUpdated: false,
    });
    if (!outcomeSaved.ok) {
      logFn("error", `click store recordOutcome failed (${outcomeSaved.error || outcomeSaved.reason || "store_error"})`);
    }
    if (delivery.pendingRecordOk === false) {
      logFn("error", `pending record write failed (${delivery.pendingRecordError || "store_io_error"})`);
    }
    logFn("choice", `delivery=${delivery.status}${delivery.via ? `(${delivery.via})` : ""}`);

    const collapsed = buildCollapsedMessage(message, {
      label: displayLabel,
      now: selectedAt,
      delivery,
      locale: config.locale,
    });
    const updateResult = await updateCardWithRetry(channel, ts, collapsed);
    if (updateResult.ok) {
      const marked = await clickStore.markCardUpdated(admission.cardKey, true);
      if (!marked.ok) {
        logFn("error", `click store markCardUpdated failed (${marked.error || marked.reason || "store_error"})`);
      }
    }
    logFn(
      updateResult.ok ? "update" : "error",
      updateResult.ok ? "collapsed" : `chat.update ${errorLine(updateResult.response?.error || "failed")}`,
    );

    await notifySelection({
      channel,
      ts,
      thread,
      actionId: verified.actionId,
      label: displayLabel,
      user,
      selectedAt,
      delivery,
      update: updateResult.response,
      cardUpdated: updateResult.ok,
      repaired: false,
    });

    return {
      ok: updateResult.ok,
      kind: "choice",
      cardUpdated: updateResult.ok,
      updateAttempts: updateResult.attempts,
      delivery,
      collapsed,
      update: updateResult.response,
      ...(updateResult.ok ? {} : { reason: "card_update_failed" }),
    };
  }

  async function handleBlockActions(payload) {
    if (!isAllowedTeam(payloadTeamId(payload))) {
      logFn("ignore", "block_actions team_mismatch");
      return { ok: false, ignored: true, reason: "team_mismatch" };
    }
    const user = actorId(payload);
    if (!isOwner(user, config.ownerId)) {
      logFn("ignore", "block_actions unauthorized");
      return { ok: false, ignored: true, reason: "unauthorized" };
    }
    const actions = Array.isArray(payload?.actions) ? payload.actions : [];
    const choiceAction = actions.find((item) => String(item?.action_id || "").startsWith("choice_"));
    if (choiceAction) {
      return handleChoiceClick(payload, choiceAction);
    }
    for (const action of actions) {
      const actionId = String(action?.action_id || "");
      if (actionId === "routines_open_aside") {
        return { ok: true, ignored: true, reason: "open_link" };
      }
      if (actionId === "routines_refresh" || actionId === "routines_page_prev" || actionId === "routines_page_next") {
        const page = Math.max(1, Math.floor(Number(action?.value || 1) || 1));
        return publishHome(user, page, payloadTeamId(payload));
      }
      if (actionId === "routine_menu") {
        return handleRoutineMenu(payload, action);
      }
    }
    logFn("ignore", "block_actions unsupported_action");
    return { ok: false, ignored: true, reason: "unsupported_action" };
  }

  async function handleEnvelope(envelope) {
    if (!envelope || typeof envelope !== "object") {
      return { ok: false, ignored: true, reason: "invalid_envelope" };
    }
    if (envelope.type === "interactive" && envelope.payload?.type === "block_actions") {
      return handleBlockActions(envelope.payload);
    }
    if (envelope.type === "events_api" && envelope.payload?.event?.type === "app_home_opened") {
      return handleHomeOpened(envelope.payload.event, envelope.payload);
    }
    logFn("ignore", `unsupported envelope ${envelope.type || "unknown"}`);
    return { ok: false, ignored: true, reason: "unsupported_envelope" };
  }

  function start(options = {}) {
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
      throw new Error(missing.join("; "));
    }
    logFn("start", "socket mode ready");
    return connectSocketMode({
      appToken: config.appToken,
      onEnvelope: handleEnvelope,
      apiFn,
      SocketClass: extensions.SocketClass,
      logFn,
      idleTimeoutMs: config.wsIdleTimeoutMs,
      signal: options.signal,
    });
  }

  return {
    verifyAuth,
    publishHome,
    handleHomeOpened,
    handleBlockActions,
    handleEnvelope,
    start,
  };
}
