/**
 * Speakable-text extraction: the voice-layer boundary that turns a character
 * card message into what the TTS should actually say aloud.
 *
 * Character cards (ST v2) conventionally mix dialogue with action beats:
 *
 *   *屏幕亮起微光…她眨了眨眼睛* "啊……你来啦。" *她的语气慢半拍* "需要帮忙吗?"
 *
 * The companion says only the quoted/unmarked dialogue; the *...* action
 * beats are stage direction, not speech. Reading them aloud would make the
 * voice "narrate" the scene. This module strips action beats and keeps the
 * speakable lines, so the voice layer — not the live run or the model — owns
 * the adaptation.
 *
 * Rules:
 *  - A `*...*` span is an action beat and is removed (single asterisks, also
 *    spanning newlines; `**bold**` survives because it is emphasis, not a
 *    beat, and is abbreviated).
 *  - A `（...）`/`(...)` span is either a short MiMo emotion/direction tag
 *    (e.g. `（轻声）` / `(whisper)`, kept for the TTS) or a long action beat
 *    (stage direction, stripped). The boundary is the tag length: a short
 *    no-punctuation token is kept, a sentence-like span is stripped, so the
 *    companion's stage direction never gets read aloud.
 *  - Everything else (quoted or plain dialogue) is kept.
 *  - Whitespace is collapsed and the result trimmed; a pure-beat input yields
 *    the empty string (nothing to say aloud).
 */

/** MiMo emotion/direction tags are short, punctuation-free tokens: keep them
 * for the TTS. A parenthesised sentence (action beat) is stripped instead. */
export const MAX_TAG_LENGTH = 12;

type LiteralReasoningFrame = Readonly<{ opening: string; closings: readonly string[]; ignoreCase: boolean }>;
const LITERAL_REASONING_FRAMES: readonly LiteralReasoningFrame[] = Object.freeze([
  Object.freeze({ opening: "<think>", closings: Object.freeze(["</think>"]), ignoreCase: true }),
  Object.freeze({ opening: "<thinking>", closings: Object.freeze(["</thinking>", "</thought>"]), ignoreCase: true }),
  Object.freeze({ opening: "<thought>", closings: Object.freeze(["</thinking>", "</thought>"]), ignoreCase: true }),
  Object.freeze({ opening: "（思考", closings: Object.freeze(["）"]), ignoreCase: false }),
  Object.freeze({ opening: "（内心", closings: Object.freeze(["）"]), ignoreCase: false }),
  Object.freeze({ opening: "（脑内", closings: Object.freeze(["）"]), ignoreCase: false }),
  Object.freeze({ opening: "【思考", closings: Object.freeze(["】"]), ignoreCase: false }),
  Object.freeze({ opening: "【内心", closings: Object.freeze(["】"]), ignoreCase: false }),
  Object.freeze({ opening: "【脑内", closings: Object.freeze(["】"]), ignoreCase: false }),
  Object.freeze({ opening: "[思考", closings: Object.freeze(["]"]), ignoreCase: false }),
  Object.freeze({ opening: "[内心", closings: Object.freeze(["]"]), ignoreCase: false }),
  Object.freeze({ opening: "[脑内", closings: Object.freeze(["]"]), ignoreCase: false }),
]);
const STRAY_TAG_CLOSERS: readonly string[] = Object.freeze(["</think>", "</thinking>", "</thought>"]);
const BRACKET_PREFIXES = Object.freeze([
  Object.freeze({ prefix: "(", closer: ")" }),
  Object.freeze({ prefix: "（", closer: "）" }),
  Object.freeze({ prefix: "[", closer: "]" }),
  Object.freeze({ prefix: "【", closer: "】" }),
]);
const BRACKET_KEYWORDS: readonly string[] = Object.freeze(["thinking", "thought", "think"]);

type OpenMarker =
  | Readonly<{ kind: "frame"; index: number; consumeLength: number; closings: readonly string[]; ignoreCase: boolean }>
  | Readonly<{ kind: "drop"; index: number; consumeLength: number }>;

function matchesFolded(text: string, at: number, literal: string, ignoreCase: boolean): boolean {
  if (at + literal.length > text.length) return false;
  const candidate = text.slice(at, at + literal.length);
  return ignoreCase ? candidate.toLowerCase() === literal.toLowerCase() : candidate === literal;
}

function earliestClosing(
  text: string,
  closings: readonly string[],
  ignoreCase: boolean,
): Readonly<{ index: number; length: number }> | undefined {
  let best: Readonly<{ index: number; length: number }> | undefined;
  for (const closing of closings) {
    for (let at = 0; at + closing.length <= text.length; at += 1) {
      if (!matchesFolded(text, at, closing, ignoreCase)) continue;
      if (best === undefined || at < best.index) best = Object.freeze({ index: at, length: closing.length });
      break;
    }
  }
  return best;
}

function findOpenMarker(text: string): OpenMarker | undefined {
  for (let index = 0; index < text.length; index += 1) {
    for (const frame of LITERAL_REASONING_FRAMES) {
      if (!matchesFolded(text, index, frame.opening, frame.ignoreCase)) continue;
      return Object.freeze({
        kind: "frame" as const,
        index,
        consumeLength: frame.opening.length,
        closings: frame.closings,
        ignoreCase: frame.ignoreCase,
      });
    }
    for (const closer of STRAY_TAG_CLOSERS) {
      if (!matchesFolded(text, index, closer, true)) continue;
      return Object.freeze({ kind: "drop" as const, index, consumeLength: closer.length });
    }
    for (const rule of BRACKET_PREFIXES) {
      if (!text.startsWith(rule.prefix, index)) continue;
      const rest = text.slice(index + rule.prefix.length);
      for (const keyword of BRACKET_KEYWORDS) {
        if (rest.length < keyword.length || rest.slice(0, keyword.length).toLowerCase() !== keyword) continue;
        const following = rest[keyword.length];
        if (following !== undefined && /[A-Za-z0-9_]/.test(following)) continue;
        if (following === undefined) break;
        return Object.freeze({
          kind: "frame" as const,
          index,
          consumeLength: rule.prefix.length + keyword.length,
          closings: Object.freeze([rule.closer]),
          ignoreCase: true,
        });
      }
    }
  }
  return undefined;
}

function potentialOpeningTailLength(text: string): number {
  let longest = 0;
  const lowerText = text.toLowerCase();
  for (const frame of LITERAL_REASONING_FRAMES) {
    const opening = frame.ignoreCase ? frame.opening.toLowerCase() : frame.opening;
    const prefixSource = frame.ignoreCase ? lowerText : text;
    for (let length = 1; length < opening.length; length += 1) {
      if (length > longest && prefixSource.endsWith(opening.slice(0, length))) longest = length;
    }
  }
  for (const closer of STRAY_TAG_CLOSERS) {
    const lowerCloser = closer.toLowerCase();
    for (let length = 1; length < lowerCloser.length; length += 1) {
      if (length > longest && lowerText.endsWith(lowerCloser.slice(0, length))) longest = length;
    }
  }
  const limit = Math.min(text.length, 16);
  for (let start = text.length - limit; start < text.length; start += 1) {
    const suffix = text.slice(start);
    if (suffix.length <= longest) continue;
    for (const rule of BRACKET_PREFIXES) {
      if (!suffix.startsWith(rule.prefix)) continue;
      const rest = suffix.slice(rule.prefix.length).toLowerCase();
      if (rest.length === 0) {
        longest = Math.max(longest, suffix.length);
        continue;
      }
      if (BRACKET_KEYWORDS.some((keyword) => keyword.startsWith(rest))) longest = Math.max(longest, suffix.length);
    }
  }
  return longest;
}

function potentialClosingTailLength(text: string, closings: readonly string[], ignoreCase: boolean): number {
  let longest = 0;
  const source = ignoreCase ? text.toLowerCase() : text;
  for (const closing of closings) {
    const literal = ignoreCase ? closing.toLowerCase() : closing;
    for (let length = 1; length < literal.length; length += 1) {
      if (length > longest && source.endsWith(literal.slice(0, length))) longest = length;
    }
  }
  return longest;
}

export type ReasoningStreamFilter = Readonly<{
  push(fragment: string): string;
  flush(): string;
  reset(): void;
}>;

export function createReasoningStreamFilter(): ReasoningStreamFilter {
  let held = "";
  let active: Readonly<{ closings: readonly string[]; ignoreCase: boolean }> | undefined;
  return Object.freeze({
    push(fragment: string): string {
      let text = held + fragment;
      held = "";
      let out = "";
      for (;;) {
        if (active !== undefined) {
          const closing = earliestClosing(text, active.closings, active.ignoreCase);
          if (closing === undefined) {
            const keep = potentialClosingTailLength(text, active.closings, active.ignoreCase);
            held = keep === 0 ? "" : text.slice(text.length - keep);
            return out;
          }
          text = text.slice(closing.index + closing.length);
          active = undefined;
          continue;
        }
        const marker = findOpenMarker(text);
        if (marker !== undefined) {
          out += text.slice(0, marker.index);
          text = text.slice(marker.index + marker.consumeLength);
          if (marker.kind === "frame") active = Object.freeze({ closings: marker.closings, ignoreCase: marker.ignoreCase });
          continue;
        }
        const keep = potentialOpeningTailLength(text);
        out += keep === 0 ? text : text.slice(0, text.length - keep);
        held = keep === 0 ? "" : text.slice(text.length - keep);
        return out;
      }
    },
    flush(): string {
      const released = active === undefined ? held : "";
      held = "";
      active = undefined;
      return released;
    },
    reset(): void {
      held = "";
      active = undefined;
    },
  });
}

export function isShortMiMoTag(inner: string): boolean {
  const trimmed = inner.trim();
  return trimmed.length > 0 && trimmed.length <= MAX_TAG_LENGTH && !/[\p{P}\p{S}]/u.test(trimmed);
}
export type SpeakableTextOptions = Readonly<{ stripActionBeats?: boolean }>;

export function stripParenthesizedBeats(input: string, options: SpeakableTextOptions = {}): string {
  if (options.stripActionBeats === false) return input;
  return input.replace(/\([^)]*\)|（[^）]*）/g, (match) => {
    const inner = match.slice(1, -1);
    return isShortMiMoTag(inner) ? match : " ";
  });
}

export function extractSpeakableText(input: string, options: SpeakableTextOptions = {}): string {
  if (typeof input !== "string" || input.length === 0) return "";
  const filter = createReasoningStreamFilter();
  let text = filter.push(input) + filter.flush();
  text = text.replace(/\*\*[^*]+\*\*/g, (match) => match.slice(2, -2));
  if (options.stripActionBeats !== false) {
    text = text.replace(/\*[^*]+\*/gs, " ");
    text = stripParenthesizedBeats(text);
  }
  text = text.replace(/\s+/g, " ").trim();
  return text;
}