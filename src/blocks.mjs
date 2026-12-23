import { POST_LIMITS, pointLength, stripWaitingLine, truncatePoints } from "./post.mjs";

export function escapeMrkdwn(value) {
  return String(value ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function toDateMs(now) {
  if (now instanceof Date) return now.getTime();
  if (typeof now === "number" && Number.isFinite(now)) return now;
  return Date.now();
}

export function formatSlackLocalTime(now = new Date()) {
  const ms = toDateMs(now);
  const unix = Math.floor(ms / 1000);
  const date = new Date(ms);
  const hh = String(date.getUTCHours()).padStart(2, "0");
  const mm = String(date.getUTCMinutes()).padStart(2, "0");
  const fallback = `${hh}:${mm} UTC`;
  return {
    unix,
    fallback,
    token: `<!date^${unix}^{time}|${fallback}>`,
  };
}

export function buildChoiceButtons(buttons, blockId = "choices") {
  const list = Array.isArray(buttons) ? buttons : [];
  if (list.length < POST_LIMITS.MIN_CHOICES || list.length > POST_LIMITS.MAX_CHOICES) {
    throw new RangeError(`buildChoiceButtons: expected ${POST_LIMITS.MIN_CHOICES} to ${POST_LIMITS.MAX_CHOICES} buttons`);
  }
  return {
    type: "actions",
    block_id: blockId,
    elements: list.map((item, idx) => {
      const number = item.number ?? idx + 1;
      const display = truncatePoints(item.label, POST_LIMITS.MAX_BUTTON_LABEL_CHARS, true);
      const button = {
        type: "button",
        action_id: `choice_${number}`,
        text: { type: "plain_text", text: display },
        value: display,
      };
      if (item.style === "primary" || item.style === "danger") {
        button.style = item.style;
      }
      return button;
    }),
  };
}

export function buildPostBlocks(post, { mentionUserId = "", mentionReason = "" } = {}) {
  const root = String(post?.root ?? "").trim();
  if (!root) throw new TypeError("buildPostBlocks: post.root is required");
  if (pointLength(root) > POST_LIMITS.MAX_MARKDOWN_BLOCK_CHARS) {
    throw new RangeError(`buildPostBlocks: root exceeds ${POST_LIMITS.MAX_MARKDOWN_BLOCK_CHARS} characters`);
  }
  const blocks = [{ type: "markdown", text: root }];
  const buttons = Array.isArray(post?.buttons) ? post.buttons : [];
  if (buttons.length) {
    blocks.push(buildChoiceButtons(buttons));
  }
  const owner = String(mentionUserId || "").trim();
  const reason = String(mentionReason || post?.mention || "").trim();
  const mentionPrefix = owner && reason ? `<@${owner}>` : "";
  if (mentionPrefix) {
    const mentionText = `${mentionPrefix} ${escapeMrkdwn(reason)}`;
    if (pointLength(mentionText) > POST_LIMITS.MAX_TEXT_OBJECT_CHARS) {
      throw new RangeError(`buildPostBlocks: mention exceeds ${POST_LIMITS.MAX_TEXT_OBJECT_CHARS} characters`);
    }
    blocks.push({
      type: "context",
      block_id: "mention",
      elements: [{ type: "mrkdwn", text: mentionText }],
    });
  }
  const replies = (post?.replies || []).map((replyText, idx) => {
    if (pointLength(replyText) > POST_LIMITS.MAX_MARKDOWN_BLOCK_CHARS) {
      throw new RangeError(`buildPostBlocks: reply ${idx + 1} exceeds ${POST_LIMITS.MAX_MARKDOWN_BLOCK_CHARS} characters`);
    }
    return {
      text: replyText,
      blocks: [{ type: "markdown", text: replyText }],
    };
  });
  return {
    text: mentionPrefix ? `${mentionPrefix} ${root}` : root,
    blocks,
    replies,
  };
}

function isKoLocale(locale) {
  return String(locale || "").trim().toLowerCase().startsWith("ko");
}

function normalizeRecordLabel(label) {
  return String(label ?? "").replace(/[\r\n]+/g, " ").replace(/\s+/g, " ").trim();
}

function statusSuffix(delivery, locale = "en") {
  const ko = isKoLocale(locale);
  const status = String(delivery?.status || "").trim();
  if (status === "posted" || status === "queued") return "";
  if (status === "not_sent") return ko ? " · 스레드 게시 실패" : " · Not posted to thread";
  return ko ? " · 스레드에서 게시 여부 확인" : " · May not have posted, check thread";
}

export function formatSelectedContext(label, { now = new Date(), delivery = null, locale = "en" } = {}) {
  const ko = isKoLocale(locale);
  const clean = normalizeRecordLabel(label);
  const display = escapeMrkdwn(truncatePoints(clean, POST_LIMITS.MAX_BUTTON_LABEL_CHARS, true));
  const { token } = formatSlackLocalTime(now);
  const suffix = statusSuffix(delivery, locale);
  return ko ? `선택: "${display}" · ${token}${suffix}` : `Selected "${display}" · ${token}${suffix}`;
}

export function formatSelectedPlainText(label, { now = new Date(), delivery = null, locale = "en" } = {}) {
  const ko = isKoLocale(locale);
  const clean = normalizeRecordLabel(label);
  const display = truncatePoints(clean, POST_LIMITS.MAX_BUTTON_LABEL_CHARS, true);
  const { fallback } = formatSlackLocalTime(now);
  const suffix = statusSuffix(delivery, locale);
  return ko ? `선택: "${display}" · ${fallback}${suffix}` : `Selected "${display}" · ${fallback}${suffix}`;
}

function extractTemporaryMentionUserId(blocks) {
  for (const block of blocks) {
    if (block?.block_id !== "mention") continue;
    const elements = Array.isArray(block.elements) ? block.elements : [];
    for (const el of elements) {
      const match = /^<@([UW][A-Z0-9]+)>/.exec(String(el?.text || "").trim());
      if (match) return match[1];
    }
  }
  return "";
}

function stripWaitingFromRichTextSection(section) {
  if (!section || section.type !== "rich_text_section" || !Array.isArray(section.elements)) return section;
  const elements = section.elements.map((el) => (el && typeof el === "object" ? { ...el } : el));
  const allText = elements.every((el) => el?.type === "text" && typeof el.text === "string");
  if (allText) {
    const joined = elements.map((el) => el.text).join("");
    const stripped = stripWaitingLine(joined);
    if (!stripped.trim()) return null;
    if (stripped === joined) return section;
    return { ...section, elements: [{ type: "text", text: stripped }] };
  }
  while (elements.length > 0) {
    const last = elements[elements.length - 1];
    if (last?.type !== "text" || typeof last.text !== "string") break;
    const stripped = stripWaitingLine(last.text);
    if (!stripped.trim()) {
      elements.pop();
      continue;
    }
    if (stripped !== last.text) {
      elements[elements.length - 1] = { ...last, text: stripped };
    }
    break;
  }
  if (elements.length === 0) return null;
  return { ...section, elements };
}

function stripWaitingFromBlock(block) {
  if (!block || typeof block !== "object") return block;
  if (block.type === "markdown" && typeof block.text === "string") {
    const next = stripWaitingLine(block.text);
    if (!next.trim()) return null;
    return next === block.text ? block : { ...block, text: next };
  }
  if (block.type === "section" && typeof block.text?.text === "string") {
    const next = stripWaitingLine(block.text.text);
    if (!next.trim()) {
      const hasFields = Array.isArray(block.fields) && block.fields.length > 0;
      if (hasFields || block.accessory) {
        const { text: _removed, ...rest } = block;
        return rest;
      }
      return null;
    }
    return next === block.text.text ? block : { ...block, text: { ...block.text, text: next } };
  }
  if (block.type === "rich_text" && Array.isArray(block.elements)) {
    const nextElements = block.elements.slice();
    while (nextElements.length > 0) {
      const last = nextElements[nextElements.length - 1];
      if (last?.type !== "rich_text_section") break;
      const cleaned = stripWaitingFromRichTextSection(last);
      if (cleaned === null) {
        nextElements.pop();
        continue;
      }
      nextElements[nextElements.length - 1] = cleaned;
      break;
    }
    if (nextElements.length === 0) return null;
    return { ...block, elements: nextElements };
  }
  return block;
}

function stripTrailingWaiting(blocks) {
  const out = [];
  for (const block of blocks) {
    const type = block?.type;
    if (type === "markdown" || type === "section" || type === "rich_text") {
      const cleaned = stripWaitingFromBlock(block);
      if (cleaned !== null) out.push(cleaned);
    } else {
      out.push(block);
    }
  }
  return out;
}

function omitBlockId(block) {
  if (!block || typeof block !== "object") return block;
  if (!("block_id" in block)) return block;
  const { block_id: _omitted, ...rest } = block;
  return rest;
}

export function buildCollapsedMessage(message, { label = "", now = new Date(), delivery = null, locale = "en" } = {}) {
  const rawBlocks = Array.isArray(message?.blocks) ? message.blocks : [];
  const tempMentionUserId = extractTemporaryMentionUserId(rawBlocks);
  const kept = rawBlocks
    .filter((block) => block?.type !== "actions" && block?.block_id !== "mention")
    .map(omitBlockId);

  let rawText = String(message?.text ?? "").trim();
  if (tempMentionUserId) {
    const prefix = `<@${tempMentionUserId}>`;
    if (rawText.startsWith(prefix)) {
      rawText = rawText.slice(prefix.length).replace(/^\s+/, "");
    }
  }
  const fallbackBody = stripWaitingLine(rawText);
  const cleanedBlocks = kept.length ? stripTrailingWaiting(kept) : [];
  const content = cleanedBlocks.length
    ? cleanedBlocks
    : [{ type: "markdown", text: fallbackBody || normalizeRecordLabel(label) }];

  const contextText = formatSelectedContext(label, { now, delivery, locale });
  const plainSelection = formatSelectedPlainText(label, { now, delivery, locale });
  const accessibleText = fallbackBody ? `${fallbackBody}\n${plainSelection}` : plainSelection;

  const blocks = [
    ...content,
    {
      type: "context",
      block_id: "selection_record",
      elements: [{ type: "mrkdwn", text: contextText }],
    },
  ];
  return {
    text: accessibleText,
    blocks,
  };
}
