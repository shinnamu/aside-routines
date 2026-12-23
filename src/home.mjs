import { escapeMrkdwn } from "./blocks.mjs";
import { isOneOffRoutine, normalizeRoutine, normalizeRun } from "./store.mjs";

const DAY_MS = 86_400_000;
const DAY_NAMES = { SU: "Sunday", MO: "Monday", TU: "Tuesday", WE: "Wednesday", TH: "Thursday", FR: "Friday", SA: "Saturday" };
const SHORT_DAYS = { SU: "Sun", MO: "Mon", TU: "Tue", WE: "Wed", TH: "Thu", FR: "Fri", SA: "Sat" };
const KO_DAYS = { SU: "일", MO: "월", TU: "화", WE: "수", TH: "목", FR: "금", SA: "토" };
const KO_FULL_DAYS = { SU: "일요일", MO: "월요일", TU: "화요일", WE: "수요일", TH: "목요일", FR: "금요일", SA: "토요일" };
const EN_ORDINALS = { "1": "first", "2": "second", "3": "third", "4": "fourth", "-1": "last" };
const KO_ORDINALS = { "1": "첫째", "2": "둘째", "3": "셋째", "4": "넷째", "-1": "마지막" };
const DAY_ORDER = ["MO", "TU", "WE", "TH", "FR", "SA", "SU"];
const WEEKDAY_SET = new Set(["MO", "TU", "WE", "TH", "FR"]);
const WEEKEND_SET = new Set(["SA", "SU"]);
const CHANNEL_ID_RE = /^[CG][A-Z0-9]+$/;
const SAFE_ASIDE_LINK_RE = /^(?:slack:\/\/[A-Za-z0-9._~:/?#[\]@!$&'()*+,;=%-]+|https:\/\/slack\.com\/app_redirect\?[A-Za-z0-9._~&=%-]+)$/;

export const DEFAULT_PAGE_SIZE = 20;
export const MAX_HOME_BLOCKS = 100;
export const MAX_SECTION_FIELD_CHARS = 2000;

const clipText = (value, max = 2900) => {
  const text = String(value ?? "");
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
};

const clipPlain = (value, max = 24) => {
  const text = String(value ?? "").trim();
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
};

const resolveLocale = (locale) => (String(locale || "").trim().toLowerCase().startsWith("ko") ? "ko" : "en");

const resolveNowMs = (now) => {
  if (now instanceof Date) return now.getTime();
  if (typeof now === "number" && Number.isFinite(now)) return now;
  return Date.now();
};

function makeDateTimeFormatter(locale, opts) {
  try {
    return new Intl.DateTimeFormat(locale, opts);
  } catch {
    const { timeZone: _ignored, ...rest } = opts || {};
    return new Intl.DateTimeFormat(locale, rest);
  }
}

function zonedParts(ms, timeZone) {
  const opts = {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  };
  if (timeZone) opts.timeZone = timeZone;
  const parts = {};
  for (const part of makeDateTimeFormatter("en-GB", opts).formatToParts(ms)) {
    parts[part.type] = part.value;
  }
  return parts;
}

function formatDayRange(days, map, joiner, rangeJoiner) {
  const ordered = [...days].sort((a, b) => DAY_ORDER.indexOf(a) - DAY_ORDER.indexOf(b));
  if (ordered.length >= 3) {
    const first = DAY_ORDER.indexOf(ordered[0]);
    const contiguous = ordered.every((day, idx) => DAY_ORDER.indexOf(day) === first + idx);
    if (contiguous) return `${map[ordered[0]]}${rangeJoiner}${map[ordered[ordered.length - 1]]}`;
  }
  return ordered.map((day) => map[day]).join(joiner);
}

function parseByDay(byDayRaw) {
  return [...new Set(String(byDayRaw || "").split(",").map((d) => d.trim()).filter((d) => Boolean(DAY_NAMES[d])))];
}

function parseByMonthDay(raw) {
  if (!raw) return { valid: true, days: [] };
  const parts = String(raw).split(",").map((v) => v.trim()).filter(Boolean);
  const days = [];
  for (const part of parts) {
    const n = Number(part);
    if (!Number.isInteger(n) || n === 0 || n > 31 || n < -1) {
      return { valid: false, days: [] };
    }
    if (!days.includes(n)) days.push(n);
  }
  return { valid: true, days };
}

function formatMonthDays(monthDays, ko) {
  if (!monthDays.length) return "";
  if (ko) {
    return monthDays.map((d) => (d === -1 ? "말일" : `${d}일`)).join(", ");
  }
  if (monthDays.length === 1) {
    const d = monthDays[0];
    if (d === -1) return "on the last day";
    return `on day ${d}`;
  }
  return `on days ${monthDays.map((d) => (d === -1 ? "last" : String(d))).join(", ")}`;
}

function formatMonthlyByDay(byDayRaw, ko) {
  const clean = String(byDayRaw || "").trim().toUpperCase();
  const match = /^([1-4]|-1)(MO|TU|WE|TH|FR|SA|SU)$/.exec(clean);
  if (!match) return "";
  const [, ord, day] = match;
  if (ko) return `${KO_ORDINALS[ord]} ${KO_FULL_DAYS[day]}`;
  return `on the ${EN_ORDINALS[ord]} ${DAY_NAMES[day]}`;
}

function formatByDayBase(days, interval, freq, ko) {
  if (interval === 1 && days.length === 5 && days.every((d) => WEEKDAY_SET.has(d))) {
    return ko ? "평일" : "Every weekday";
  }
  if (interval === 1 && days.length === 2 && days.every((d) => WEEKEND_SET.has(d))) {
    return ko ? "주말" : "Every weekend";
  }
  if (ko) {
    const dayLabel = days.length === 1 ? KO_DAYS[days[0]] : formatDayRange(days, KO_DAYS, "·", "~");
    if (interval === 1) return days.length === 1 ? `매주 ${dayLabel}` : dayLabel;
    return freq === "DAILY" ? `${interval}일마다 (${dayLabel})` : `${interval}주마다 ${dayLabel}`;
  }
  const dayLabel = days.length === 1 ? DAY_NAMES[days[0]] : formatDayRange(days, SHORT_DAYS, ", ", "-");
  if (interval === 1) return `Every ${dayLabel}`;
  return freq === "DAILY" ? `Every ${interval} days (${dayLabel})` : `Every ${interval} weeks on ${dayLabel}`;
}

function parseRruleMeta(rrule) {
  const source = String(rrule || "").trim();
  const lines = source.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  let tzid = "";
  let dtstart = null;
  for (const l of lines) {
    if (!tzid) {
      const tzMatch = /(?:^|;)TZID=([^:;]+)/i.exec(l);
      if (tzMatch) tzid = tzMatch[1].trim();
    }
    if (!dtstart && /^DTSTART(?:;[^:]*)?:/i.test(l)) {
      const colonIdx = l.indexOf(":");
      const val = colonIdx >= 0 ? l.slice(colonIdx + 1).trim() : "";
      const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z)?$/i.exec(val);
      if (m) {
        const lineTzMatch = /(?:^|;)TZID=([^:;]+)/i.exec(l);
        dtstart = {
          year: Number(m[1]),
          month: Number(m[2]),
          day: Number(m[3]),
          hour: Number(m[4]),
          minute: Number(m[5]),
          second: Number(m[6]),
          isUtc: Boolean(m[7]),
          tzid: lineTzMatch ? lineTzMatch[1].trim() : "",
        };
      }
    }
  }
  const line = lines.find((item) => /^RRULE:/i.test(item)) || lines.find((item) => /(?:^|;)FREQ=/i.test(item)) || "";
  const map = {};
  for (const part of line.replace(/^RRULE:/i, "").split(";")) {
    const idx = part.indexOf("=");
    if (idx > 0) map[part.slice(0, idx).trim().toUpperCase()] = part.slice(idx + 1).trim().toUpperCase();
  }
  return { map, tzid, dtstart };
}

function parseRruleClocks(map) {
  if (!map.BYHOUR) return [];
  const hours = [
    ...new Set(
      map.BYHOUR.split(",").map((val) => Number(val.trim())).filter((n) => Number.isInteger(n) && n >= 0 && n <= 23),
    ),
  ].sort((a, b) => a - b);
  if (hours.length === 0) return [];
  const rawMinutes = map.BYMINUTE !== undefined
    ? map.BYMINUTE.split(",").map((val) => Number(val.trim())).filter((n) => Number.isInteger(n) && n >= 0 && n <= 59)
    : [0];
  const minutes = [...new Set(rawMinutes.length ? rawMinutes : [0])].sort((a, b) => a - b);
  const clocks = [];
  for (const h of hours) {
    for (const m of minutes) {
      clocks.push(`${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`);
    }
  }
  return clocks;
}

function formatUtcOffsetFromMinutes(diffMinutes) {
  const sign = diffMinutes >= 0 ? "+" : "-";
  const abs = Math.abs(diffMinutes);
  const hh = String(Math.floor(abs / 60)).padStart(2, "0");
  const mm = String(abs % 60).padStart(2, "0");
  return `UTC${sign}${hh}:${mm}`;
}

function resolveScheduleTimeZoneLabel(clocks, tzid, nextRunIso, displayTimeZone) {
  const effectiveTz = displayTimeZone || Intl.DateTimeFormat().resolvedOptions().timeZone || "";
  if (tzid) {
    if (!effectiveTz || tzid !== effectiveTz) return tzid;
    return "";
  }
  if (!clocks.length || !nextRunIso || !effectiveTz) return "";
  const ms = Date.parse(nextRunIso);
  if (Number.isNaN(ms)) return "";
  const displayParts = zonedParts(ms, effectiveTz);
  const displayClock = `${displayParts.hour}:${displayParts.minute}`;
  if (clocks.includes(displayClock)) return "";

  const hostTz = Intl.DateTimeFormat().resolvedOptions().timeZone || "";
  if (hostTz && hostTz !== effectiveTz) {
    const hostParts = zonedParts(ms, hostTz);
    if (clocks.includes(`${hostParts.hour}:${hostParts.minute}`)) return hostTz;
  }
  const utcParts = zonedParts(ms, "UTC");
  const utcClock = `${utcParts.hour}:${utcParts.minute}`;
  if (clocks.includes(utcClock)) return "UTC";

  const utcMin = Number(utcParts.hour) * 60 + Number(utcParts.minute);
  let bestDiff = null;
  for (const clock of clocks) {
    const [ch, cm] = clock.split(":").map(Number);
    let diff = (ch * 60 + cm) - utcMin;
    if (diff > 14 * 60) diff -= 24 * 60;
    if (diff < -12 * 60) diff += 24 * 60;
    if (bestDiff === null || Math.abs(diff) < Math.abs(bestDiff)) {
      bestDiff = diff;
    }
  }
  return bestDiff === null ? "" : formatUtcOffsetFromMinutes(bestDiff);
}

function formatRruleClock(map, tzid, nextRunIso, timeZone) {
  const clocks = parseRruleClocks(map);
  if (clocks.length > 0) {
    const tzLabel = resolveScheduleTimeZoneLabel(clocks, tzid, nextRunIso, timeZone);
    const joined = clocks.join(", ");
    return tzLabel ? `${joined} (${tzLabel})` : joined;
  }
  if (nextRunIso) {
    const ms = Date.parse(nextRunIso);
    if (!Number.isNaN(ms)) {
      const p = zonedParts(ms, timeZone);
      return `${p.hour}:${p.minute}`;
    }
  }
  return "";
}

function formatUntilSuffix(untilRaw, ko) {
  if (!untilRaw) return "";
  const match = /^(\d{4})(\d{2})(\d{2})/.exec(String(untilRaw).trim());
  if (!match) return "";
  const dateText = `${match[1]}-${match[2]}-${match[3]}`;
  return ko ? ` (${dateText}까지)` : ` (until ${dateText})`;
}

function formatPartsDateClock(parts, lang, nowMs, timeZone, { omitClock = false, capitalize = false } = {}) {
  const np = zonedParts(nowMs, timeZone);
  const diff = (
    Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day)) -
    Date.UTC(Number(np.year), Number(np.month) - 1, Number(np.day))
  ) / DAY_MS;
  const hhmm = `${String(parts.hour).padStart(2, "0")}:${String(parts.minute).padStart(2, "0")}`;
  const midUtc = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), 12, 0, 0);
  if (lang === "ko") {
    let dayLabel;
    if (diff === 0) dayLabel = "오늘";
    else if (diff === 1) dayLabel = "내일";
    else {
      const weekday = makeDateTimeFormatter("ko-KR", { timeZone: "UTC", weekday: "short" }).format(midUtc);
      dayLabel = `${Number(parts.month)}/${Number(parts.day)}(${weekday})`;
    }
    return omitClock ? dayLabel : `${dayLabel} ${hhmm}`;
  }
  let dayLabel;
  if (diff === 0) dayLabel = capitalize ? "Today" : "today";
  else if (diff === 1) dayLabel = capitalize ? "Tomorrow" : "tomorrow";
  else dayLabel = makeDateTimeFormatter("en-US", { timeZone: "UTC", month: "short", day: "numeric" }).format(midUtc);
  return omitClock ? dayLabel : `${dayLabel} ${hhmm}`;
}

function formatDateClockLabel(iso, lang, nowMs, timeZone, options = {}) {
  if (!iso) return "";
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return "";
  return formatPartsDateClock(zonedParts(ms, timeZone), lang, nowMs, timeZone, options);
}

function formatOneOffSchedule(item, dtstart, lang, nowMs, timeZone) {
  if (item.nextRunAt) {
    const label = formatDateClockLabel(item.nextRunAt, lang, nowMs, timeZone, { capitalize: true });
    if (label) return label;
  }
  if (dtstart) {
    if (dtstart.isUtc) {
      const iso = `${String(dtstart.year).padStart(4, "0")}-${String(dtstart.month).padStart(2, "0")}-${String(dtstart.day).padStart(2, "0")}T${String(dtstart.hour).padStart(2, "0")}:${String(dtstart.minute).padStart(2, "0")}:${String(dtstart.second).padStart(2, "0")}Z`;
      const label = formatDateClockLabel(iso, lang, nowMs, timeZone, { capitalize: true });
      if (label) return label;
    } else {
      const base = formatPartsDateClock(dtstart, lang, nowMs, timeZone, { capitalize: true });
      const tzLabel = dtstart.tzid && timeZone && dtstart.tzid !== timeZone ? ` (${dtstart.tzid})` : "";
      return `${base}${tzLabel}`;
    }
  }
  return lang === "ko" ? "1회" : "Once";
}

export function formatScheduleText(rawItem, lang, timeZone, now) {
  const item = normalizeRoutine(rawItem);
  if (!item) return "";
  const { map, tzid, dtstart } = parseRruleMeta(item.rrule);
  const ko = lang === "ko";
  if (Number(map.COUNT || 0) === 1) {
    return formatOneOffSchedule(item, dtstart, lang, resolveNowMs(now), timeZone);
  }
  const freq = map.FREQ || "";
  if (!freq) return "";
  const interval = Math.max(1, Number(map.INTERVAL || 1) || 1);
  const clock = formatRruleClock(map, tzid, item.nextRunAt, timeZone);
  const untilSuffix = formatUntilSuffix(map.UNTIL, ko);
  if (freq === "DAILY") {
    const days = parseByDay(map.BYDAY);
    if (days.length > 0 && days.length < 7) {
      const base = formatByDayBase(days, interval, "DAILY", ko);
      return `${clock ? `${base} ${clock}` : base}${untilSuffix}`;
    }
    const base = ko ? (interval === 1 ? "매일" : `${interval}일마다`) : (interval === 1 ? "Every day" : `Every ${interval} days`);
    return `${clock ? `${base} ${clock}` : base}${untilSuffix}`;
  }
  if (freq === "WEEKLY") {
    const days = parseByDay(map.BYDAY);
    if (days.length === 0) {
      const base = ko ? (interval === 1 ? "매주" : `${interval}주마다`) : (interval === 1 ? "Every week" : `Every ${interval} weeks`);
      return `${clock ? `${base} ${clock}` : base}${untilSuffix}`;
    }
    const base = formatByDayBase(days, interval, "WEEKLY", ko);
    return `${clock ? `${base} ${clock}` : base}${untilSuffix}`;
  }
  if (freq === "HOURLY") return `${ko ? (interval === 1 ? "매시간" : `${interval}시간마다`) : (interval === 1 ? "Every hour" : `Every ${interval} hours`)}${untilSuffix}`;
  if (freq === "MINUTELY") return `${ko ? (interval === 1 ? "매분" : `${interval}분마다`) : (interval === 1 ? "Every minute" : `Every ${interval} minutes`)}${untilSuffix}`;
  if (freq === "MONTHLY") {
    if (map.BYSETPOS) return "";
    const base = ko ? (interval === 1 ? "매달" : `${interval}개월마다`) : (interval === 1 ? "Every month" : `Every ${interval} months`);
    if (map.BYDAY) {
      if (map.BYMONTHDAY) return "";
      const byDayLabel = formatMonthlyByDay(map.BYDAY, ko);
      if (!byDayLabel) return "";
      const parts = [base, byDayLabel, clock].filter(Boolean);
      return `${parts.join(" ")}${untilSuffix}`;
    }
    const monthDayMeta = parseByMonthDay(map.BYMONTHDAY);
    if (!monthDayMeta.valid) return "";
    const dayLabel = formatMonthDays(monthDayMeta.days, ko);
    const parts = [base, dayLabel, clock].filter(Boolean);
    return `${parts.join(" ")}${untilSuffix}`;
  }
  if (freq === "YEARLY") {
    const base = ko ? (interval === 1 ? "매년" : `${interval}년마다`) : (interval === 1 ? "Every year" : `Every ${interval} years`);
    return `${clock ? `${base} ${clock}` : base}${untilSuffix}`;
  }
  return "";
}

function formatEpoch(value, lang, timeZone) {
  if (value === null || value === undefined || value === "") return "";
  let ms = NaN;
  if (typeof value === "number" && Number.isFinite(value) && value > 0) {
    ms = value > 1e12 ? value : value * 1000;
  } else if (typeof value === "string") {
    const asNum = Number(value);
    if (Number.isFinite(asNum) && asNum > 0) ms = asNum > 1e12 ? asNum : asNum * 1000;
    else ms = Date.parse(value);
  }
  if (!Number.isFinite(ms) || ms <= 0) return "";
  const p = zonedParts(ms, timeZone);
  if (lang === "ko") return `${Number(p.month)}/${Number(p.day)} ${p.hour}:${p.minute}`;
  const datePart = makeDateTimeFormatter("en-US", { ...(timeZone ? { timeZone } : {}), month: "short", day: "numeric" }).format(ms);
  return `${datePart}, ${p.hour}:${p.minute}`;
}

export function formatRoutineStatus(status, lang) {
  const s = String(status || "").trim().toLowerCase();
  if (lang === "ko") {
    if (s === "active") return "활성";
    if (s === "paused") return "일시 정지됨";
    if (s === "completed") return "완료됨";
    return s || "알 수 없음";
  }
  if (s === "active") return "Active";
  if (s === "paused") return "Paused";
  if (s === "completed") return "Completed";
  return s ? s[0].toUpperCase() + s.slice(1) : "Unknown";
}

function isFailedRunStatus(status) {
  const s = String(status || "").trim().toLowerCase();
  return s === "error" || s === "errored" || s === "failed";
}

function formatRunStatus(status, lang) {
  const s = String(status || "").trim().toLowerCase();
  if (lang === "ko") {
    if (s === "idle" || s === "completed") return "완료됨";
    if (s === "running" || s === "working" || s === "active") return "실행 중";
    if (isFailedRunStatus(s)) return "실패";
    if (s === "aborted" || s === "interrupted") return "중단됨";
    if (s === "suspended") return "확인 필요";
    return s || "알 수 없음";
  }
  if (s === "idle" || s === "completed") return "Completed";
  if (s === "running" || s === "working" || s === "active") return "Running";
  if (isFailedRunStatus(s)) return "Failed";
  if (s === "aborted") return "Aborted";
  if (s === "interrupted") return "Interrupted";
  if (s === "suspended") return "Needs attention";
  return s ? s[0].toUpperCase() + s.slice(1) : "Unknown";
}

function toEpochSeconds(value) {
  if (value === null || value === undefined || value === "") return NaN;
  const n = Number(value);
  if (Number.isFinite(n) && n > 0) return n > 1e12 ? n / 1000 : n;
  const parsed = Date.parse(String(value));
  return Number.isNaN(parsed) ? NaN : parsed / 1000;
}

function formatDuration(startVal, endVal) {
  const startSec = toEpochSeconds(startVal);
  const endSec = toEpochSeconds(endVal);
  const diff = endSec - startSec;
  if (!Number.isFinite(diff) || diff <= 0) return "";
  if (diff < 60) return `${Math.round(diff)}s`;
  const mins = Math.floor(diff / 60);
  const secs = Math.round(diff % 60);
  return secs > 0 ? `${mins}m ${secs}s` : `${mins}m`;
}

function formatModelMrkdwn(sessionConfigRaw) {
  if (!sessionConfigRaw) return "";
  let cfg;
  try {
    cfg = typeof sessionConfigRaw === "string" ? JSON.parse(sessionConfigRaw) : sessionConfigRaw;
  } catch {
    return "";
  }
  const model = cfg?.model;
  if (!model) return "";
  const id = String(model.modelId || model.provider || "").replace(/`/g, "").trim();
  if (!id) return "";
  const effort = model.thinkingLevel && model.thinkingLevel !== "off" ? ` (${escapeMrkdwn(model.thinkingLevel)})` : "";
  return `\`${escapeMrkdwn(id)}\`${effort}`;
}

function formatChannelMarkup(item, resolveChannel) {
  if (typeof resolveChannel === "function") {
    try {
      const custom = String(resolveChannel(item) ?? "").trim();
      if (custom) {
        if (CHANNEL_ID_RE.test(custom)) return `<#${custom}>`;
        if (/^<#[CG][A-Z0-9]+(?:\|[^>\n]+)?>$/.test(custom)) return custom;
        return escapeMrkdwn(custom);
      }
    } catch {}
  }
  const clean = String(item?.channelId || "").trim();
  return CHANNEL_ID_RE.test(clean) ? `<#${clean}>` : "";
}

function resolveDisplayName(item, resolveName) {
  if (typeof resolveName === "function") {
    try {
      const custom = String(resolveName(item) ?? "").trim();
      if (custom) return custom;
    } catch {}
  }
  return String(item?.name || item?.id || "").trim();
}

function hasMatchingSingleClock(item, scheduleText, timeZone) {
  if (!item?.nextRunAt || !scheduleText) return false;
  const { map, tzid } = parseRruleMeta(item.rrule);
  const clocks = parseRruleClocks(map);
  if (clocks.length !== 1) return false;
  if (!scheduleText.includes(clocks[0])) return false;
  if (resolveScheduleTimeZoneLabel(clocks, tzid, item.nextRunAt, timeZone)) return false;
  const ms = Date.parse(item.nextRunAt);
  if (Number.isNaN(ms)) return false;
  const p = zonedParts(ms, timeZone);
  return clocks[0] === `${p.hour}:${p.minute}`;
}

function formatRoutineRowText(item, lang, nowMs, timeZone, resolveChannel, resolveName) {
  const oneOff = isOneOffRoutine(item);
  const rawSchedule = formatScheduleText(item, lang, timeZone, nowMs);
  const schedule = rawSchedule || (lang === "ko" ? "사용자 지정" : "Custom schedule");
  const title = `*${escapeMrkdwn(resolveDisplayName(item, resolveName))}*`;
  const channel = formatChannelMarkup(item, resolveChannel);
  const head = channel ? `${title}  ${channel}` : title;
  const meta = [schedule];
  if (item.status === "paused" || item.status === "completed") {
    meta.push(formatRoutineStatus(item.status, lang));
  } else if (!oneOff && item.nextRunAt) {
    const omitClock = hasMatchingSingleClock(item, rawSchedule, timeZone);
    const next = formatDateClockLabel(item.nextRunAt, lang, nowMs, timeZone, { omitClock, capitalize: false });
    if (next) {
      meta.push(lang === "ko" ? `다음은 ${next}` : `Next ${next}`);
    }
  }
  if (isFailedRunStatus(item.lastRunStatus)) {
    meta.push(lang === "ko" ? "최근 실행 실패" : "Last run failed");
  }
  return `${head}\n${meta.join(" · ")}`;
}

function buildRoutineRowBlock(item, lang, nowMs, timeZone, resolveChannel, resolveName) {
  const block = {
    type: "section",
    text: { type: "mrkdwn", text: clipText(formatRoutineRowText(item, lang, nowMs, timeZone, resolveChannel, resolveName)) },
  };
  if (item.id) {
    block.block_id = `routine_row_${item.id}`;
    block.accessory = {
      type: "overflow",
      action_id: "routine_menu",
      options: [
        { text: { type: "plain_text", text: lang === "ko" ? "세부사항" : "Details" }, value: `details:${item.id}` },
        { text: { type: "plain_text", text: lang === "ko" ? "실행 기록" : "Run history" }, value: `history:${item.id}` },
      ],
    };
  }
  return block;
}

function safeErrorText(payload, ko) {
  const code = payload?.code || "";
  if (code === "db_not_found") {
    return ko
      ? "로컬 Aside 루틴 데이터베이스를 찾지 못했습니다. Aside를 한 번 실행했는지와 ASIDE_STATE_DB 설정을 확인하세요."
      : "Local Aside routine database is not available. Open Aside on this machine or check ASIDE_STATE_DB.";
  }
  return ko
    ? "로컬 Aside 루틴 데이터베이스를 읽지 못했습니다. 읽기 권한과 데이터베이스 상태를 확인하세요."
    : "Unable to read the local Aside routine database. Check read permissions and database status.";
}

export function buildRoutinesHomeView(routinesPayload, options = {}) {
  const lang = resolveLocale(options.locale);
  const ko = lang === "ko";
  const nowMs = resolveNowMs(options.now);
  const timeZone = options.timeZone;
  const resolveChannel = options.resolveChannel;
  const resolveName = options.resolveName;
  const pageSize = Math.max(1, Math.min(40, Math.floor(Number(options.pageSize ?? DEFAULT_PAGE_SIZE) || DEFAULT_PAGE_SIZE)));
  const requestedPage = Math.max(1, Math.floor(Number(options.page ?? 1) || 1));
  const stamp = routinesPayload?.measuredAt || "";
  const blocks = [];

  let page = 1;
  let totalPages = 1;

  if (!routinesPayload?.ok) {
    blocks.push({
      type: "section",
      block_id: "routines_home_error",
      text: { type: "mrkdwn", text: safeErrorText(routinesPayload, ko) },
    });
  } else {
    const list = (routinesPayload.routines || []).map(normalizeRoutine).filter(Boolean);
    const active = list.filter((item) => item.status === "active");
    const paused = list.filter((item) => item.status === "paused");

    if (list.length === 0) {
      blocks.push({
        type: "section",
        block_id: "routines_home_empty",
        text: {
          type: "mrkdwn",
          text: ko
            ? "*루틴 없음*\nAside에서 예약 루틴을 만들면 여기에 표시됩니다."
            : "*No routines*\nCreate a scheduled routine in Aside to see it here.",
        },
      });
    } else {
      const ordered = [...active, ...paused];
      totalPages = Math.max(1, Math.ceil(ordered.length / pageSize));
      page = Math.min(requestedPage, totalPages);
      const start = (page - 1) * pageSize;
      const slice = ordered.slice(start, start + pageSize);

      const pageSuffix = totalPages > 1 ? (ko ? ` · ${page}/${totalPages}페이지` : ` · Page ${page}/${totalPages}`) : "";
      const summary = ko
        ? `*활성 ${active.length}개*${paused.length > 0 ? ` · 일시 정지 ${paused.length}개` : ""}${pageSuffix}`
        : `*${active.length} active*${paused.length > 0 ? ` · ${paused.length} paused` : ""}${pageSuffix}`;
      blocks.push({
        type: "context",
        block_id: "routines_home_summary",
        elements: [{ type: "mrkdwn", text: clipText(summary) }],
      });

      slice.forEach((item) => {
        blocks.push({ type: "divider" });
        blocks.push(buildRoutineRowBlock(item, lang, nowMs, timeZone, resolveChannel, resolveName));
      });
    }
  }

  const actionElements = [];
  if (totalPages > 1 && page > 1) {
    actionElements.push({
      type: "button",
      action_id: "routines_page_prev",
      text: { type: "plain_text", text: ko ? "이전" : "Prev" },
      value: String(page - 1),
    });
  }
  if (totalPages > 1 && page < totalPages) {
    actionElements.push({
      type: "button",
      action_id: "routines_page_next",
      text: { type: "plain_text", text: ko ? "다음" : "Next" },
      value: String(page + 1),
    });
  }
  actionElements.push({
    type: "button",
    action_id: "routines_refresh",
    text: { type: "plain_text", text: ko ? "새로 고침" : "Refresh" },
    value: String(page),
  });
  const rawAsideLink = String(options.asideLink || "").trim();
  const safeAsideLink = SAFE_ASIDE_LINK_RE.test(rawAsideLink) ? rawAsideLink : "";
  if (safeAsideLink) {
    actionElements.push({
      type: "button",
      action_id: "routines_open_aside",
      text: { type: "plain_text", text: ko ? "Aside 열기" : "Open Aside" },
      url: safeAsideLink,
    });
  }

  const footer = [
    { type: "divider" },
    {
      type: "context",
      block_id: "routines_home_footer",
      elements: [
        {
          type: "mrkdwn",
          text: `${stamp ? (ko ? `${stamp} 기준 · ` : `Updated ${stamp} · `) : ""}aside-routines · ${ko ? "읽기 전용" : "Read-only"}`,
        },
      ],
    },
    {
      type: "actions",
      block_id: "routines_home_actions",
      elements: actionElements,
    },
  ];

  const roomForExtra = Math.max(0, MAX_HOME_BLOCKS - blocks.length - footer.length);
  const safeExtra = Array.isArray(options.extraBlocks)
    ? options.extraBlocks.filter((b) => b && typeof b === "object" && typeof b.type === "string").slice(0, roomForExtra)
    : [];
  const finalBlocks = [...blocks, ...safeExtra, ...footer].slice(0, MAX_HOME_BLOCKS);
  return {
    type: "home",
    blocks: finalBlocks,
  };
}

export function buildRoutineDetailsModal(rawRoutine, options = {}) {
  const lang = resolveLocale(options.locale);
  const ko = lang === "ko";
  const nowMs = resolveNowMs(options.now);
  const timeZone = options.timeZone;
  if (options.error) {
    return {
      type: "modal",
      title: { type: "plain_text", text: ko ? "루틴 세부사항" : "Routine details" },
      close: { type: "plain_text", text: ko ? "닫기" : "Close" },
      blocks: [
        {
          type: "section",
          text: { type: "mrkdwn", text: safeErrorText(options.error, ko) },
        },
      ],
    };
  }
  const routine = normalizeRoutine(rawRoutine);
  if (!routine) {
    return {
      type: "modal",
      title: { type: "plain_text", text: ko ? "루틴 세부사항" : "Routine details" },
      close: { type: "plain_text", text: ko ? "닫기" : "Close" },
      blocks: [
        {
          type: "section",
          text: { type: "mrkdwn", text: ko ? "루틴을 찾지 못했습니다." : "Routine not found." },
        },
      ],
    };
  }

  const oneOff = isOneOffRoutine(routine);
  const schedule = formatScheduleText(routine, lang, timeZone, nowMs) || (ko ? "사용자 지정" : "Custom schedule");
  const statusLabel = formatRoutineStatus(routine.status, lang);
  const nextLabel = routine.status === "paused" || routine.status === "completed" || !routine.nextRunAt
    ? (ko ? "예정 없음" : "Not scheduled")
    : (formatDateClockLabel(routine.nextRunAt, lang, nowMs, timeZone, { capitalize: true }) || (ko ? "예정 없음" : "Not scheduled"));
  const lastRunStamp = routine.runCount > 0 ? formatEpoch(routine.lastRunAt, lang, timeZone) : "";
  const lastRunLabel = lastRunStamp
    ? (isFailedRunStatus(routine.lastRunStatus) ? `${lastRunStamp} · ${ko ? "실패" : "Failed"}` : lastRunStamp)
    : (ko ? "아직 실행 안 함" : "Not run yet");
  const modelMarkup = formatModelMrkdwn(routine.sessionConfig);
  const channel = formatChannelMarkup(routine, options.resolveChannel);
  const displayName = resolveDisplayName(routine, options.resolveName);

  const fields = [
    {
      type: "mrkdwn",
      text: clipText(`*${ko ? "상태" : "Status"}*\n${escapeMrkdwn(statusLabel)}`, MAX_SECTION_FIELD_CHARS),
    },
    {
      type: "mrkdwn",
      text: clipText(`*${ko ? "일정" : "Schedule"}*\n${escapeMrkdwn(schedule)}`, MAX_SECTION_FIELD_CHARS),
    },
  ];
  if (!oneOff) {
    fields.push({
      type: "mrkdwn",
      text: clipText(`*${ko ? "다음 실행" : "Next run"}*\n${escapeMrkdwn(nextLabel)}`, MAX_SECTION_FIELD_CHARS),
    });
  }
  fields.push({
    type: "mrkdwn",
    text: clipText(`*${ko ? "최근 실행" : "Last run"}*\n${escapeMrkdwn(lastRunLabel)}`, MAX_SECTION_FIELD_CHARS),
  });
  if (channel) {
    fields.push({ type: "mrkdwn", text: clipText(`*${ko ? "채널" : "Channel"}*\n${channel}`, MAX_SECTION_FIELD_CHARS) });
  }
  if (modelMarkup) {
    fields.push({ type: "mrkdwn", text: clipText(`*${ko ? "모델" : "Model"}*\n${modelMarkup}`, MAX_SECTION_FIELD_CHARS) });
  }

  const footerText = ko
    ? "읽기 전용 · 편집과 일시 정지는 Aside에서 합니다"
    : "Read-only · Edit or pause in Aside";

  const blocks = [
    { type: "section", fields },
    {
      type: "context",
      elements: [{ type: "mrkdwn", text: footerText }],
    },
  ];

  return {
    type: "modal",
    title: { type: "plain_text", text: clipPlain(displayName, 24) || (ko ? "루틴 세부사항" : "Routine details") },
    close: { type: "plain_text", text: ko ? "닫기" : "Close" },
    blocks,
  };
}

export function buildRoutineHistoryModal(rawRoutine, runs = [], options = {}) {
  const lang = resolveLocale(options.locale);
  const ko = lang === "ko";
  const timeZone = options.timeZone;
  if (options.error) {
    return {
      type: "modal",
      title: { type: "plain_text", text: ko ? "실행 기록" : "Run history" },
      close: { type: "plain_text", text: ko ? "닫기" : "Close" },
      blocks: [
        {
          type: "section",
          text: { type: "mrkdwn", text: safeErrorText(options.error, ko) },
        },
      ],
    };
  }
  const routine = normalizeRoutine(rawRoutine);
  const schedule = routine ? (formatScheduleText(routine, lang, timeZone, options.now) || (ko ? "사용자 지정" : "Custom schedule")) : "";
  const title = (routine ? resolveDisplayName(routine, options.resolveName) : "") || (ko ? "루틴" : "Routine");
  const list = Array.isArray(runs) ? runs.map(normalizeRun).filter(Boolean) : [];

  const blocks = [
    {
      type: "context",
      elements: [{ type: "mrkdwn", text: clipText(`*${escapeMrkdwn(title)}*${schedule ? ` · ${escapeMrkdwn(schedule)}` : ""}`) }],
    },
    { type: "divider" },
  ];

  if (list.length === 0) {
    blocks.push({
      type: "section",
      text: {
        type: "mrkdwn",
        text: ko ? "*실행 기록 없음*\n루틴이 실행되면 여기에 표시됩니다." : "*No runs yet*\nRuns will appear here after this routine runs.",
      },
    });
  } else {
    const lines = list.slice(0, 15).map((run) => {
      const when = formatEpoch(run.createdAt, lang, timeZone) || (ko ? "알 수 없음" : "Unknown time");
      const status = formatRunStatus(run.status, lang);
      const duration = formatDuration(run.createdAt, run.updatedAt);
      return `• *${escapeMrkdwn(when)}* · ${escapeMrkdwn(status)}${duration ? ` · ${escapeMrkdwn(duration)}` : ""}`;
    });
    blocks.push({ type: "section", text: { type: "mrkdwn", text: clipText(lines.join("\n")) } });
    const tzLabel = timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
    const totalRuns = Number(routine?.runCount || 0);
    const footer = totalRuns > lines.length
      ? (ko ? `최근 ${lines.length}회 (총 ${totalRuns}회) · ${tzLabel}` : `Latest ${lines.length} of ${totalRuns} runs · ${tzLabel}`)
      : (ko ? `최근 ${lines.length}회 실행 · ${tzLabel}` : `Showing latest ${lines.length} ${lines.length === 1 ? "run" : "runs"} · ${tzLabel}`);
    blocks.push({
      type: "context",
      elements: [{ type: "mrkdwn", text: escapeMrkdwn(footer) }],
    });
  }

  return {
    type: "modal",
    title: { type: "plain_text", text: ko ? "실행 기록" : "Run history" },
    close: { type: "plain_text", text: ko ? "닫기" : "Close" },
    blocks,
  };
}
