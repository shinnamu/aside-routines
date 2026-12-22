export const POST_LIMITS = Object.freeze({
  MAX_ROOT_CHARS: 450,
  MIN_CHOICES: 2,
  MAX_CHOICES: 5,
  RECOMMENDED_MAX_CHOICES: 3,
  MAX_BUTTON_LABEL_CHARS: 75,
  MAX_MARKDOWN_BLOCK_CHARS: 12000,
  MAX_TEXT_OBJECT_CHARS: 3000,
  MOBILE_VIEWPORT_PX: 375,
  LARGE_FONT_PT: 22,
  ONE_SCREEN_HEIGHT_PX: 520,
});

export const THREAD_MARKER = "===THREAD===";

const MARKER_SINGLE_LINE = /^[ \t]*===THREAD===[ \t]*$/;
const FENCE_LINE = /^\s*```/;
const CODE_SPANS = /```[\s\S]*?```|`[^`\n]*`/g;
const WAITING_LINE_RE = /^[ \t]*Waiting on[ \t]+(?:owner|you(?:[ \t]+\S+)*|your[ \t]+[^\n]+|<@[UW][A-Z0-9]+>|[A-Z][A-Za-z0-9._-]*(?:[ \t]+[A-Z][A-Za-z0-9._-]*){0,2})\.?[ \t]*$/;
const TRAILING_WAITING_RE = /(?:\r?\n)+[ \t]*Waiting on[ \t]+(?:owner|you(?:[ \t]+\S+)*|your[ \t]+[^\n]+|<@[UW][A-Z0-9]+>|[A-Z][A-Za-z0-9._-]*(?:[ \t]+[A-Z][A-Za-z0-9._-]*){0,2})\.?[ \t]*$/;
const BOLD_FLANK_PUNCT = /[\p{P}\p{S}]/u;
const BOLD_FLANK_WS = /\s/;
const VALID_STYLES = new Set(["primary", "danger"]);
const WIDE_CHAR_RE = /[\u1100-\u11ff\u2e80-\u9fff\uac00-\ud7af\uf900-\ufaff\ufe10-\ufe6f\uff00-\uff60\uffe0-\uffe6]/;
const COLON_TIME_TAIL_RE = /^\d{1,2}:\d{2}(?:\s|$|\b)/;
const COLON_QTY_TAIL_RE = /^\d+(?:[.,–-]\d+)?(?:\s*(?:개|건|회|명|분|시간|일|주|월|원|%|px|ms|s|m|h|units?|items?|hrs?|hours?|mins?|minutes?|days?))?(?:\s|$)/i;

const toText = (value) => String(value ?? "").replace(/\r\n/g, "\n");
const isFlankWs = (ch) => !ch || BOLD_FLANK_WS.test(ch);
const isFlankPunct = (ch) => Boolean(ch) && BOLD_FLANK_PUNCT.test(ch);
const isFlankWord = (ch) => Boolean(ch) && !isFlankWs(ch) && !isFlankPunct(ch);

function escapeMrkdwnLength(text) {
  return String(text ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").length;
}

function stripVisibleMarkdownLinks(text) {
  return toText(text).replace(/(```[\s\S]*?```|`[^`\n]*`)|\[([^\]]*)\]\([^)]*\)/g, (match, code, label) => {
    if (code !== undefined) return code;
    return label;
  });
}

export function pointLength(value) {
  const text = String(value ?? "");
  return /[\uD800-\uDBFF][\uDC00-\uDFFF]/.test(text) ? [...text].length : text.length;
}

export function truncatePoints(value, max, ellipsis = false) {
  const text = String(value ?? "");
  const chars = [...text];
  if (chars.length <= max) return text;
  return ellipsis ? `${chars.slice(0, max - 1).join("")}…` : chars.slice(0, max).join("");
}

export function visibleLength(text) {
  return pointLength(stripVisibleMarkdownLinks(text).trim());
}

export function stripWaitingLine(text) {
  const lines = toText(text).split("\n");
  while (lines.length > 0 && WAITING_LINE_RE.test(lines[lines.length - 1])) {
    lines.pop();
    while (lines.length > 0 && lines[lines.length - 1].trim() === "") lines.pop();
  }
  return lines.join("\n").replace(TRAILING_WAITING_RE, "").trimEnd();
}

export function hasWaitingPhrase(text) {
  const plain = toText(text).replace(CODE_SPANS, "");
  return plain.split("\n").some((line) => WAITING_LINE_RE.test(line));
}

export function cleanButtonLabel(raw) {
  const stripped = String(raw ?? "")
    .replace(/\*\*/g, "")
    .replace(/[\r\n]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^\d+\.\s+/, "")
    .trim();
  if (!stripped) return "";
  let head = stripped.replace(/\s*\((?:추천|recommended)\)\s*$/i, "").trim();
  const colonMatch = /^(.+?)(?::\s+|：\s*)(.+)$/.exec(head);
  if (colonMatch) {
    const candidate = colonMatch[1].trim();
    const tail = colonMatch[2].trim();
    const preserveTail = COLON_TIME_TAIL_RE.test(tail) || COLON_QTY_TAIL_RE.test(tail);
    if (candidate && !/https?$/i.test(candidate) && !preserveTail) {
      head = candidate;
    }
  }
  head = head.replace(/\s*\((?:추천|recommended)\)\s*$/i, "").trim();
  return head;
}

export function splitThreadSections(raw) {
  const text = toText(raw);
  if (!text.includes(THREAD_MARKER)) {
    const trimmed = text.trim();
    return { splitSeen: false, root: trimmed, replies: [], parts: trimmed ? [trimmed] : [] };
  }
  const sections = [];
  let current = [];
  let inFence = false;
  let splitSeen = false;
  for (const line of text.split("\n")) {
    if (FENCE_LINE.test(line)) {
      inFence = !inFence;
      current.push(line);
      continue;
    }
    if (!inFence && MARKER_SINGLE_LINE.test(line)) {
      splitSeen = true;
      sections.push(current.join("\n"));
      current = [];
      continue;
    }
    current.push(line);
  }
  sections.push(current.join("\n"));
  const trimmedSections = sections.map((part) => part.trim());
  const root = trimmedSections[0] || "";
  const replies = trimmedSections.slice(1).filter(Boolean);
  return { splitSeen, root, replies, parts: root ? [root, ...replies] : replies };
}

function hasBoldFlankingError(part) {
  if (!part.includes("**")) return false;
  const text = part.replace(/```[\s\S]*?```/g, "");
  let inBold = false;
  let codeTicks = 0;
  let prev = "";
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (ch === "\n") {
      if (prev === "\n") {
        inBold = false;
        codeTicks = 0;
        prev = "";
      } else {
        prev = "\n";
      }
      i += 1;
      continue;
    }
    if (codeTicks > 0) {
      if (ch === "`") {
        let j = i;
        while (j < text.length && text[j] === "`") j += 1;
        if (j - i === codeTicks) codeTicks = 0;
        prev = "`";
        i = j;
        continue;
      }
      const cp = text.codePointAt(i);
      const step = cp > 0xffff ? 2 : 1;
      prev = text.slice(i, i + step);
      i += step;
      continue;
    }
    if (ch === "\\" && i + 1 < text.length) {
      const cp = text.codePointAt(i + 1);
      const step = cp > 0xffff ? 2 : 1;
      prev = text.slice(i + 1, i + 1 + step);
      i += 1 + step;
      continue;
    }
    if (ch === "`") {
      let j = i;
      while (j < text.length && text[j] === "`") j += 1;
      const run = j - i;
      const nextPara = text.indexOf("\n\n", j);
      const limit = nextPara < 0 ? text.length : nextPara;
      const rest = text.slice(j, limit);
      const closeRe = new RegExp(`(?<!\`)\`{${run}}(?!\`)`);
      if (closeRe.test(rest)) codeTicks = run;
      prev = "`";
      i = j;
      continue;
    }
    if (ch === "*") {
      let j = i;
      while (j < text.length && text[j] === "*") j += 1;
      const run = j - i;
      if (run === 2) {
        const nextCp = j < text.length ? text.codePointAt(j) : 0;
        const next = j < text.length ? text.slice(j, j + (nextCp > 0xffff ? 2 : 1)) : "";
        if (!inBold) {
          if (!isFlankWs(next)) {
            if (isFlankPunct(next) && isFlankWord(prev)) return true;
            inBold = true;
          }
        } else if (!isFlankWs(prev)) {
          if (isFlankPunct(prev) && isFlankWord(next)) return true;
          inBold = false;
        }
      }
      prev = "*";
      i = j;
      continue;
    }
    const cp = text.codePointAt(i);
    const step = cp > 0xffff ? 2 : 1;
    prev = text.slice(i, i + step);
    i += step;
  }
  return false;
}

function checkMarkupPart(part, flag) {
  const plain = part.replace(CODE_SPANS, "");
  if (/^#{1,6}\s/m.test(plain)) flag("heading", "markdown # headings are not allowed; lead with a plain conclusion or question");
  if (/^---+\s*$/m.test(plain)) flag("horizontal_rule", `--- horizontal rules are not allowed; use a blank line or ${THREAD_MARKER}`);
  if (/^1\.\s+[^/\n]+\/\s*2\.\s+/m.test(plain)) flag("inline_choices", "numbered choices must each be on their own line");
  if (hasWaitingPhrase(part)) flag("waiting_phrase", "omit personal waiting lines such as Waiting on owner.");
  if (/\*\*[^*\n]*`\*\*|\*\*`[^`\n]*\*\*/.test(part)) {
    flag("bold_backtick", "bold markers overlap backticks and break Slack markdown");
  } else if (hasBoldFlankingError(part)) {
    flag("bold_flanking", "bold markers next to punctuation and a following word break Slack markdown");
  }
  let inFence = false;
  let previousNumbered = false;
  for (const line of part.split("\n")) {
    if (FENCE_LINE.test(line)) {
      inFence = !inFence;
      previousNumbered = false;
      continue;
    }
    if (inFence) continue;
    const stripped = line.trim();
    const match = /^(?:\*\*)?(\d+)\.(?:\*\*)?\s+\S/.exec(stripped);
    if (match) {
      if (!previousNumbered && Number(match[1]) !== 1) {
        flag("numbering", `numbered lists must start at 1 (${stripped.slice(0, 30)})`);
      }
      previousNumbered = true;
    } else if (stripped) {
      previousNumbered = false;
    }
  }
}

function extractNumberedChoices(text) {
  const lines = toText(text).split("\n");
  let inFence = false;
  let current = [];
  const blocks = [];
  const flush = () => {
    if (current.length) blocks.push(current);
    current = [];
  };
  for (const line of lines) {
    if (FENCE_LINE.test(line)) {
      inFence = !inFence;
      flush();
      continue;
    }
    if (inFence) continue;
    const stripped = line.trim();
    const match = /^(?:\*\*)?(\d+)\.(?:\*\*)?\s+(.+)$/.exec(stripped);
    if (match) {
      current.push({ number: Number(match[1]), raw: match[2].trim() });
    } else if (stripped) {
      flush();
    }
  }
  flush();
  const validStarts = blocks.filter((block) => block[0].number === 1 && block.every((item, idx) => item.number === idx + 1));
  if (!validStarts.length) return [];
  const last = validStarts[validStarts.length - 1];
  return last.map((item) => {
    const label = cleanButtonLabel(item.raw);
    return { label, value: label };
  });
}

export function parseButtonsSpec(spec) {
  if (spec === undefined || spec === null || spec === "") return [];
  if (Array.isArray(spec)) return spec;
  if (typeof spec === "string") {
    const trimmed = spec.trim();
    if (!trimmed) return [];
    if (trimmed.startsWith("[")) {
      const parsed = JSON.parse(trimmed);
      if (!Array.isArray(parsed)) throw new TypeError("buttons JSON must be an array");
      return parsed;
    }
    return trimmed.split(",").map((item) => item.trim()).filter(Boolean);
  }
  throw new TypeError("buttons must be an array or string");
}

function normalizeButtonItem(item, index, flag) {
  if (typeof item === "string") {
    const label = cleanButtonLabel(item);
    if (!label) {
      flag("empty_button_label", `button ${index + 1} label is empty`);
      return null;
    }
    return { number: index + 1, label, value: label };
  }
  if (!item || typeof item !== "object" || Array.isArray(item)) {
    flag("invalid_button", `button ${index + 1} must be a string or object`);
    return null;
  }
  const rawLabel = typeof item.label === "string" ? item.label : "";
  const label = cleanButtonLabel(rawLabel);
  if (!label) {
    flag("empty_button_label", `button ${index + 1} label is empty`);
    return null;
  }

  const rawStyle = item.style !== undefined && item.style !== null ? String(item.style).trim() : "";
  const explicitDefault = rawStyle === "default";
  let explicitStyle = "";
  if (rawStyle && !explicitDefault) {
    if (!VALID_STYLES.has(rawStyle)) {
      flag("invalid_button_style", `button "${label}" has unsupported style "${rawStyle}"; use default, primary, or danger`);
      return null;
    }
    explicitStyle = rawStyle;
  }

  const isConfirm = item.kind === "confirm" || item.confirm === true;
  const isDanger = item.kind === "danger" || item.destructive === true;
  const conflict =
    (isConfirm && isDanger) ||
    (item.destructive === false && (explicitStyle === "danger" || item.kind === "danger")) ||
    (item.confirm === false && (explicitStyle === "primary" || item.kind === "confirm")) ||
    (isConfirm && (explicitStyle === "danger" || explicitDefault)) ||
    (isDanger && (explicitStyle === "primary" || explicitDefault)) ||
    (item.kind === "default" && Boolean(explicitStyle));

  if (conflict) {
    flag("button_style_conflict", `button "${label}" has conflicting style and semantic intent`);
    return null;
  }

  if (item.value !== undefined && item.value !== null && String(item.value).trim() !== "") {
    const cleanedValue = cleanButtonLabel(String(item.value));
    const trimmedValue = String(item.value).trim();
    if (trimmedValue !== label && cleanedValue !== label) {
      flag("button_value_mismatch", `button "${label}" value must match its visible label`);
      return null;
    }
  }

  const style = explicitStyle || (isConfirm ? "primary" : isDanger ? "danger" : "");
  const out = { number: index + 1, label, value: label };
  if (style) out.style = style;
  return out;
}

function visualWidthUnits(text) {
  let units = 0;
  for (const ch of [...String(text ?? "")]) {
    units += WIDE_CHAR_RE.test(ch) ? 1.0 : 0.56;
  }
  return units;
}

export function estimateMobileLayout(postOrText, options = {}) {
  const viewportWidthPx = Number(options.viewportWidthPx ?? POST_LIMITS.MOBILE_VIEWPORT_PX);
  const fontSizePt = Number(options.fontSizePt ?? POST_LIMITS.LARGE_FONT_PT);
  const oneScreenHeightPx = Number(options.oneScreenHeightPx ?? POST_LIMITS.ONE_SCREEN_HEIGHT_PX);
  const contentWidthPt = Math.max(160, viewportWidthPx - 64);
  const lineHeightPx = fontSizePt * 1.38;
  const paragraphGapPx = fontSizePt * 0.55;

  const root = typeof postOrText === "string" ? postOrText : String(postOrText?.root ?? "");
  const buttons = Array.isArray(postOrText?.buttons) ? postOrText.buttons : [];
  const hasMention = Boolean(options.hasMention ?? postOrText?.mention);

  const visibleRoot = stripVisibleMarkdownLinks(root).trim();
  let lineCount = 0;
  let blankLines = 0;
  for (const line of visibleRoot ? visibleRoot.split("\n") : []) {
    if (!line.trim()) {
      blankLines += 1;
      continue;
    }
    const clean = line.replace(/\*\*/g, "").replace(/`/g, "");
    const widthPx = visualWidthUnits(clean) * fontSizePt;
    lineCount += Math.max(1, Math.ceil(widthPx / contentWidthPt));
  }
  const bodyHeightPx = Math.round(lineCount * lineHeightPx + blankLines * paragraphGapPx);

  let buttonRows = 0;
  if (buttons.length > 0) {
    buttonRows = 1;
    let rowWidth = 0;
    const buttonGap = 8;
    for (const button of buttons) {
      const label = typeof button === "string" ? button : String(button?.label ?? "");
      const btnWidth = Math.min(contentWidthPt, Math.ceil(visualWidthUnits(label) * (fontSizePt * 0.85) + 28));
      if (rowWidth > 0 && rowWidth + buttonGap + btnWidth > contentWidthPt) {
        buttonRows += 1;
        rowWidth = btnWidth;
      } else {
        rowWidth = rowWidth > 0 ? rowWidth + buttonGap + btnWidth : btnWidth;
      }
    }
  }
  const singleButtonHeight = Math.max(36, Math.round(fontSizePt * 1.65));
  const buttonsHeightPx = buttonRows > 0 ? buttonRows * singleButtonHeight + (buttonRows - 1) * 8 + 12 : 0;
  const mentionHeightPx = hasMention ? Math.round(fontSizePt * 1.35) + 8 : 0;
  const totalHeightPx = bodyHeightPx + buttonsHeightPx + mentionHeightPx;
  const fitsOneScreen = totalHeightPx <= oneScreenHeightPx;
  const warnings = [];
  if (!fitsOneScreen) {
    warnings.push({
      code: "mobile_overflow",
      message: `estimated height ${totalHeightPx}px at ${viewportWidthPx}px/${fontSizePt}pt exceeds ${oneScreenHeightPx}px one-screen budget`,
    });
  }

  return {
    viewportWidthPx,
    fontSizePt,
    contentWidthPt,
    lineCount,
    bodyHeightPx,
    buttonRows,
    buttonsHeightPx,
    mentionHeightPx,
    totalHeightPx,
    oneScreenHeightPx,
    fitsOneScreen,
    warnings,
  };
}

export function validatePost(input, options = {}) {
  const isThreadReply = Boolean(
    options.isThreadReply ?? (input && typeof input === "object" && !Array.isArray(input) ? input.isThreadReply : false),
  );
  const defaultMaxRoot = isThreadReply ? POST_LIMITS.MAX_MARKDOWN_BLOCK_CHARS : POST_LIMITS.MAX_ROOT_CHARS;
  const maxRoot = Number(options.maxRoot ?? defaultMaxRoot);
  const errors = [];
  const warnings = [];
  const flag = (code, message) => errors.push({ code, message });
  const warn = (code, message) => warnings.push({ code, message });

  let rawRoot = "";
  let extraReplies = [];
  let explicitButtons;
  let autoButtons = Boolean(options.autoButtons);
  let mention = "";

  if (typeof input === "string") {
    const split = splitThreadSections(input);
    rawRoot = split.root;
    extraReplies = [...split.replies];
  } else if (input && typeof input === "object" && !Array.isArray(input)) {
    const split = splitThreadSections(String(input.root ?? input.body ?? ""));
    rawRoot = split.root;
    extraReplies = [...split.replies];
    if (input.autoButtons !== undefined) {
      autoButtons = Boolean(input.autoButtons);
    }
    if (input.thread !== undefined && input.thread !== null) {
      const list = Array.isArray(input.thread) ? input.thread : [input.thread];
      for (const item of list) {
        const sub = splitThreadSections(String(item ?? ""));
        if (sub.root) extraReplies.push(sub.root);
        extraReplies.push(...sub.replies);
      }
    }
    if (input.buttons !== undefined && input.buttons !== null) {
      if (typeof input.buttons === "string" && input.buttons.trim().toLowerCase() === "auto") {
        autoButtons = true;
      } else {
        try {
          explicitButtons = parseButtonsSpec(input.buttons);
        } catch (error) {
          flag("invalid_buttons", error.message);
        }
      }
    }
    mention = String(input.mention ?? "").trim();
  } else {
    flag("invalid_input", "post input must be a string or object");
  }

  const root = toText(rawRoot).trim();
  const replies = extraReplies.map((item) => toText(item).trim()).filter(Boolean);

  if (!root) {
    flag("empty_root", "root message body is empty");
  } else {
    checkMarkupPart(root, flag);
    if (pointLength(root) > POST_LIMITS.MAX_MARKDOWN_BLOCK_CHARS) {
      flag("root_too_long", `root exceeds Slack markdown block limit of ${POST_LIMITS.MAX_MARKDOWN_BLOCK_CHARS} characters`);
    }
  }
  for (let i = 0; i < replies.length; i += 1) {
    const reply = replies[i];
    checkMarkupPart(reply, flag);
    if (pointLength(reply) > POST_LIMITS.MAX_MARKDOWN_BLOCK_CHARS) {
      flag("reply_too_long", `thread reply ${i + 1} exceeds Slack markdown block limit of ${POST_LIMITS.MAX_MARKDOWN_BLOCK_CHARS} characters`);
    }
  }

  if (mention && escapeMrkdwnLength(mention) + 24 > POST_LIMITS.MAX_TEXT_OBJECT_CHARS) {
    flag("mention_too_long", `mention exceeds Slack text object limit of ${POST_LIMITS.MAX_TEXT_OBJECT_CHARS} characters`);
  }

  const length = visibleLength(root);
  if (length > maxRoot) {
    flag(
      "over_budget",
      `root is ${length} characters, over the ${maxRoot} limit; keep the root concise and move details after ${THREAD_MARKER} (auto-splitting is disabled)`,
    );
  }

  const rawButtons = explicitButtons !== undefined
    ? explicitButtons
    : (autoButtons ? extractNumberedChoices(root) : []);
  const buttons = [];
  if (rawButtons.length > 0) {
    if (rawButtons.length < POST_LIMITS.MIN_CHOICES) {
      flag("too_few_buttons", `buttons require at least ${POST_LIMITS.MIN_CHOICES} choices (got ${rawButtons.length})`);
    }
    if (rawButtons.length > POST_LIMITS.MAX_CHOICES) {
      flag("too_many_buttons", `buttons allow at most ${POST_LIMITS.MAX_CHOICES} choices (got ${rawButtons.length})`);
    }
    if (rawButtons.length > POST_LIMITS.RECOMMENDED_MAX_CHOICES && rawButtons.length <= POST_LIMITS.MAX_CHOICES) {
      warn("many_buttons", `2 to ${POST_LIMITS.RECOMMENDED_MAX_CHOICES} buttons are recommended (got ${rawButtons.length})`);
    }
    const seen = new Set();
    for (let i = 0; i < rawButtons.length; i += 1) {
      const normalized = normalizeButtonItem(rawButtons[i], i, flag);
      if (!normalized) continue;
      if (pointLength(normalized.label) > POST_LIMITS.MAX_BUTTON_LABEL_CHARS) {
        flag("button_label_too_long", `button "${normalized.label.slice(0, 24)}..." exceeds ${POST_LIMITS.MAX_BUTTON_LABEL_CHARS} characters`);
      }
      const dedupeKey = normalized.label.toLowerCase();
      if (seen.has(dedupeKey)) {
        flag("duplicate_button_label", `duplicate button display label "${normalized.label}"`);
      } else {
        seen.add(dedupeKey);
        buttons.push(normalized);
      }
    }
  }

  const layout = estimateMobileLayout({ root, buttons, mention }, options.mobile);
  if (!isThreadReply) {
    warnings.push(...layout.warnings);
  }

  return {
    ok: errors.length === 0,
    errors,
    warnings,
    length,
    max: maxRoot,
    root,
    replies,
    buttons,
    mention,
    layout,
  };
}

export function composePost(input, options = {}) {
  const report = validatePost(input, options);
  if (!report.ok) {
    const first = report.errors[0];
    const error = new Error(first.message);
    error.code = `ERR_POST_${first.code.toUpperCase()}`;
    error.errors = report.errors;
    throw error;
  }
  return Object.freeze({
    root: report.root,
    replies: Object.freeze([...report.replies]),
    buttons: Object.freeze(report.buttons.map((button) => Object.freeze({ ...button }))),
    mention: report.mention,
    length: report.length,
    warnings: Object.freeze([...report.warnings]),
    layout: Object.freeze({ ...report.layout }),
  });
}
