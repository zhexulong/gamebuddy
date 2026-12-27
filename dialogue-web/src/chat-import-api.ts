import { CHAT_LIFECYCLE_STATUSES, type ChatLifecycleStatus } from "./chat-lifecycle-statuses.generated";
import { TavernProblemError, validateProblem } from "./reference-pipeline-api";

export type ChatImportRequestV1 = Readonly<{
  apiVersion: 1;
  jsonl: string;
  title?: string;
}>;

export type ChatImportChatEntryV1 = Readonly<{
  handle: string;
  title: string | null;
  status: ChatLifecycleStatus;
  managementRevision: number;
  isSelected: boolean;
  updatedAtMs: number;
  preview: string | null;
}>;

export type ChatImportResultV1 = Readonly<{
  apiVersion: 1;
  chat: ChatImportChatEntryV1;
  importedMessageCount: number;
  skippedSystemCount: number;
}>;

function isChatEntry(value: unknown): value is ChatImportChatEntryV1 {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const entry = value as Record<string, unknown>;
  return (
    typeof entry.handle === "string" &&
    entry.handle.length > 0 &&
    (entry.title === null || typeof entry.title === "string") &&
    (CHAT_LIFECYCLE_STATUSES as readonly string[]).includes(String(entry.status)) &&
    Number.isSafeInteger(entry.managementRevision) &&
    (entry.managementRevision as number) >= 0 &&
    typeof entry.isSelected === "boolean" &&
    Number.isSafeInteger(entry.updatedAtMs) &&
    (entry.updatedAtMs as number) >= 0 &&
    (entry.preview === null || typeof entry.preview === "string")
  );
}

export function validateChatImportResult(value: unknown): ChatImportResultV1 {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("invalid_chat_import_response");
  }
  const result = value as Record<string, unknown>;
  if (
    result.apiVersion !== 1 ||
    !isChatEntry(result.chat) ||
    !Number.isSafeInteger(result.importedMessageCount) ||
    (result.importedMessageCount as number) < 0 ||
    !Number.isSafeInteger(result.skippedSystemCount) ||
    (result.skippedSystemCount as number) < 0
  ) {
    throw new Error("invalid_chat_import_response");
  }
  return value as ChatImportResultV1;
}

export async function importChatFile(
  input: Readonly<{ jsonl: string; title?: string }>,
  options: Readonly<{ csrfToken: string; idempotencyKey: string }>,
): Promise<ChatImportResultV1> {
  if (
    typeof input.jsonl !== "string" ||
    typeof options.csrfToken !== "string" ||
    options.csrfToken.length === 0 ||
    typeof options.idempotencyKey !== "string" ||
    options.idempotencyKey.length === 0 ||
    (input.title !== undefined && typeof input.title !== "string")
  ) {
    throw new Error("invalid_chat_import_request");
  }
  const body: ChatImportRequestV1 = {
    apiVersion: 1,
    jsonl: input.jsonl,
    ...(input.title === undefined ? {} : { title: input.title }),
  };
  const response = await fetch("/api/tavern/v1/chat/import", {
    method: "POST",
    credentials: "same-origin",
    headers: {
      Accept: "application/json",
      "Content-Type": "application/json",
      "x-csrf-token": options.csrfToken,
      "idempotency-key": options.idempotencyKey,
    },
    body: JSON.stringify(body),
  });
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    payload = undefined;
  }
  if (!response.ok) throw new TavernProblemError(validateProblem(payload));
  if (response.status !== 201) throw new Error("invalid_chat_import_status");
  return validateChatImportResult(payload);
}
