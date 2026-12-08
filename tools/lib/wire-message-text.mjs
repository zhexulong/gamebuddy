/**
 * The text one wire message carries, whatever shape its content took.
 *
 * <p>
 * Three live-run files each spelled this: the Chat wire contract, the post-history probe, and the tool-refusal gate. The rule
 * they share is short and is the whole point - a message's text is a string when the producer wrote a string and the joined
 * text parts when it wrote a structured array - so it lives here once and each caller keeps its own name for it.
 * </p>
 *
 * @param {{ content?: unknown } | undefined} message
 * @returns {string}
 */
export function wireMessageText(message) {
  const content = message?.content;
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((part) => (typeof part === "string" ? part : typeof part?.text === "string" ? part.text : ""))
    .join("");
}
