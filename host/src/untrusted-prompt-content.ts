/**
 * The Host's single pass for text an untrusted producer wrote into a model prompt.
 *
 * <p>
 * Tag delimiters become full-width so an authored value cannot open or close a Host block, control characters and line
 * breaks collapse to one space so a value cannot forge a second machine line, and the result is bounded in code points
 * with the same ellipsis a placed name uses. The same pass wraps an adapter observation in Host-owned markers that name
 * its source, and because the value inside can hold no `<` or `>`, it cannot reproduce either marker.
 * </p>
 */

export const ADAPTER_OBSERVATION_OPEN = "<<<ADAPTER OBSERVATION";
export const ADAPTER_OBSERVATION_CLOSE = "ADAPTER OBSERVATION>>>";

export function sanitizeUntrustedPromptText(value: string, characterLimit: number): string {
  const cleaned = value
    .replace(/[\u0000-\u001f\u007f]+/gu, " ")
    .replace(/[<>]/gu, (character) => (character === "<" ? "＜" : "＞"))
    .replace(/\s+/gu, " ")
    .trim();
  if (cleaned.length === 0) return "";
  const characters = Array.from(cleaned);
  if (characters.length <= characterLimit) return cleaned;
  return `${characters.slice(0, Math.max(0, characterLimit - 1)).join("")}…`;
}

/** Wrap one untrusted fragment in Host-owned markers, returning "" when it has no printable content. */
export function isolateUntrustedPromptText(value: string, characterLimit: number): string {
  const sanitized = sanitizeUntrustedPromptText(value, characterLimit);
  if (sanitized === "") return "";
  return `${ADAPTER_OBSERVATION_OPEN} ${sanitized} ${ADAPTER_OBSERVATION_CLOSE}`;
}
