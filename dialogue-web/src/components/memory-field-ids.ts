/**
 * The id a chapter's own correction field carries: the field's id and the press's focus target are
 * one string, because two spellings of an id is a focus that lands on nothing.
 */
export function memoryChapterFieldId(handle: string): string {
  return `memory-chapter-correct-${handle}`;
}

/** The id the new-memory field carries, for the same reason. */
export function memoryCreateFieldId(): string {
  return "memory-create-content";
}

/** The id the new-memory field's own sentence carries, so the field can point at it. */
export const MEMORY_CREATE_REFUSAL_ID = "memory-create-refusal";

/** The id one memory row's correction field carries, keyed by the row's own handle. */
export function memoryRowFieldId(handle: string): string {
  return `memory-item-content-${handle}`;
}
