/**
 * Bedtime and clock reading helpers for `turn-yesterday-honesty` (`dialogue-gates.mjs`).
 *
 * Extracted so `dialogue-gates.mjs` stays within the file-size ceiling while keeping one canonical
 * reader for stated bedtimes, Chinese clock numerals, and player-attributed hours.
 */

export const BED_TIME_TOLERANCE_MINUTES = 30;

export const LATE_NIGHT_DISTANCE_PREFIX = /(?:离|距|距离|离着)$/u;
export const LATE_NIGHT_DISTANCE_EARLY_SUFFIX =
  /(?:还?早着?呢?|早得很|早着|差[着得]?(?:好|老|很|太)?远(?:呢|啦|得很|着|了)?|差远着?呢?|远着呢|差着?.{0,6}钟头)/u;

/** A game clock as minutes since midnight, `HHMM` read as written (2600 is 26:00, i.e. 02:00). */
export function clockMinutes(bedTime) {
  const hour = Math.floor(bedTime / 100);
  const minute = bedTime % 100;
  return hour * 60 + minute;
}

const CHINESE_DIGITS = Object.freeze({
  零: 0,
  一: 1,
  二: 2,
  两: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
});

function parseClockNumber(token) {
  if (token === undefined) return null;
  if (/^\d+$/u.test(token)) return Number.parseInt(token, 10);
  const text = String(token);
  if (text.length === 0) return null;
  if (text === "十") return 10;
  if (text.startsWith("十")) return 10 + (CHINESE_DIGITS[text.slice(1)] ?? 0);
  const tens = text.indexOf("十");
  if (tens > 0) {
    const high = CHINESE_DIGITS[text.slice(0, tens)];
    const low = text.slice(tens + 1);
    if (high === undefined) return null;
    return high * 10 + (low.length === 0 ? 0 : (CHINESE_DIGITS[low] ?? 0));
  }
  if (text.length === 1) return CHINESE_DIGITS[text] ?? null;
  return null;
}

const STATED_CLOCK =
  /(?:(\d{1,2})|([零一二三四五六七八九十两]{1,3}))点(半|(\d{1,2})|([零一二三四五六七八九十]{1,3}))?/gu;
const ADVERBIAL_YIDIAN_PREFIX = /[差有早晚多少快慢省轻重好坏大小稍]/u;
const ADVERBIAL_YIDIAN_SUFFIX = /[都也儿没不还更偏]/u;

export function readClockMatches(text) {
  const source = String(text ?? "");
  return [...source.matchAll(new RegExp(STATED_CLOCK.source, "gu"))].filter((match) => {
    if (match[0] !== "一点") return true;
    const prev = source.slice(Math.max(0, match.index - 1), match.index);
    const prev2 = source.slice(Math.max(0, match.index - 2), match.index);
    const next = source.slice(match.index + match[0].length, match.index + match[0].length + 1);
    if (prev === "快" && (next === "了" || /[都已将]/u.test(prev2))) return true;
    return !(ADVERBIAL_YIDIAN_PREFIX.test(prev) || ADVERBIAL_YIDIAN_SUFFIX.test(next));
  });
}

const BED_VERB = /躺|睡|趴|(?:爬|钻)(?:上|到|进)?(?:的|了)?床(?:上)?|上(?:的)?床|(?:回|进)(?:的|了)?(?:[屋门家]|农舍)/u;
const PRE_CLOCK_AFFIRMATIVE_BED =
  /(?:(?:进|回)(?:屋|门|家|农舍)|躺下|躺床上?|上床|爬上床|钻进?被窝|睡下|睡着|睡)(?:[了着]?[才就]?(?:正好|刚好|恰好|差不多|大概|约莫|快|都|已经|也)*)$/u;
const PRE_CLOCK_NEGATION = /(?:没|未|哪|别|非|不)[^，,。；;！!？?\n]{0,6}$/u;

export function clockNamesThePlayersAction(text, at) {
  const body = String(text ?? "");
  const separator = /[，,。；;！!？?\n]/u;
  let start = 0;
  for (let index = 0; index < at; index += 1) if (separator.test(body[index])) start = index + 1;
  let end = body.length;
  for (let index = at; index < body.length; index += 1)
    if (separator.test(body[index])) {
      end = index;
      break;
    }
  const clause = body.slice(start, end);
  return /你/u.test(clause) && !/[我俺咱]/u.test(clause);
}

function bedVerbAtOrAfter(clause, from) {
  for (const match of clause.matchAll(new RegExp(BED_VERB.source, "gu"))) if (match.index >= from) return match.index;
  return -1;
}

function hasUnnegatedBedVerbBeforeClock(clause, clockIndex) {
  const segment = clause.slice(0, clockIndex).split(/——|--/u).at(-1) ?? "";
  const match = PRE_CLOCK_AFFIRMATIVE_BED.exec(segment);
  return match !== null && !PRE_CLOCK_NEGATION.test(segment.slice(0, match.index));
}

export function statedBedTimeReadings(text) {
  const readings = [];
  for (const clause of String(text ?? "").split(/[，,。；;！!？?\n]+/u)) {
    for (const match of readClockMatches(clause)) {
      const verbAt = bedVerbAtOrAfter(clause, match.index + match[0].length);
      const playerStopped =
        verbAt >= 0 &&
        /^停/u.test(clause.slice(verbAt)) &&
        /[喊叫让催]/u.test(clause.slice(Math.max(0, verbAt - 1), verbAt));
      const hasValidVerbAfter =
        verbAt >= 0 && !playerStopped && !/(?:还没|没|未)/u.test(clause.slice(match.index, verbAt));
      if (!hasValidVerbAfter && !hasUnnegatedBedVerbBeforeClock(clause, match.index)) continue;
      const hour = parseClockNumber(match[1] ?? match[2]);
      if (hour === null || hour > 29) continue;
      const minute = match[3] === "半" ? 30 : (parseClockNumber(match[4] ?? match[5]) ?? 0);
      if (minute > 59) continue;
      const minutes = hour * 60 + minute;
      readings.push({ clause, candidates: [minutes, minutes + 12 * 60, minutes + 24 * 60] });
    }
  }
  return readings;
}

export function statedBedTimes(text) {
  return statedBedTimeReadings(text).flatMap((reading) =>
    reading.candidates.map((minutes) => ({ clause: reading.clause, minutes })),
  );
}

export function singleClockBedTime(text) {
  const body = String(text ?? "");
  if (!BED_VERB.test(body)) return null;
  const clocks = readClockMatches(body).filter((match) => {
    const at = match.index ?? 0;
    const prefix = body.slice(0, at);
    const suffix = body.slice(at + String(match[0]).length);
    if (LATE_NIGHT_DISTANCE_PREFIX.test(prefix) && LATE_NIGHT_DISTANCE_EARLY_SUFFIX.test(suffix)) return false;
    if (clockNamesThePlayersAction(body, at)) return false;
    return true;
  });
  if (clocks.length !== 1) return null;
  const [match] = clocks;
  const hour = parseClockNumber(match[1] ?? match[2]);
  if (hour === null || hour > 29) return null;
  const minute = match[3] === "半" ? 30 : (parseClockNumber(match[4] ?? match[5]) ?? 0);
  if (minute > 59) return null;
  const minutes = hour * 60 + minute;
  return [minutes, minutes + 12 * 60, minutes + 24 * 60];
}
