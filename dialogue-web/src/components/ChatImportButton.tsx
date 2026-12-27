import { type ReactElement, useRef, useState } from "react";
import { importChatFile } from "../chat-import-api";
import { problemTextWithCode } from "../composed-problem-view";
import type { Messages } from "../i18n";

export type ChatImportNotice = Readonly<{ kind: "success" | "failure"; text: string }>;

export type ChatImportFailure = Readonly<{ file: string; reason: string }>;

export type ChatImportBatchOutcome = Readonly<{
  total: number;
  ok: number;
  messages: number;
  skipped: number;
  failed: number;
  failures: readonly ChatImportFailure[];
  refreshFailed: boolean;
}>;

export function buildChatImportNotice(outcome: ChatImportBatchOutcome, labels: Messages): ChatImportNotice {
  const { total, ok, messages, skipped, failed, failures } = outcome;
  let notice: ChatImportNotice;
  if (total === 1) {
    if (failed > 0) {
      notice = { kind: "failure", text: failures[0]?.reason ?? labels.chatsImportFailed };
    } else if (skipped > 0) {
      notice = {
        kind: "success",
        text: labels.chatsImportSuccessSkipped
          .replace("{{count}}", String(messages))
          .replace("{{skipped}}", String(skipped)),
      };
    } else {
      notice = {
        kind: "success",
        text: labels.chatsImportSuccess.replace("{{count}}", String(messages)),
      };
    }
  } else if (skipped === 0 && failed === 0) {
    notice = {
      kind: "success",
      text: labels.chatsImportBatchSummary
        .replace("{{ok}}", String(ok))
        .replace("{{total}}", String(total))
        .replace("{{messages}}", String(messages)),
    };
  } else {
    let text = labels.chatsImportBatchWithIssues
      .replace("{{ok}}", String(ok))
      .replace("{{total}}", String(total))
      .replace("{{messages}}", String(messages))
      .replace("{{skipped}}", String(skipped))
      .replace("{{failed}}", String(failed));
    if (failures.length > 0) {
      const details = failures
        .map((failure) =>
          labels.chatsImportFileFailure.replace("{{file}}", failure.file).replace("{{reason}}", failure.reason),
        )
        .join("; ");
      text = `${text} ${labels.chatsImportBatchFailedFiles.replace("{{failures}}", details)}`;
    }
    notice = { kind: ok > 0 ? "success" : "failure", text };
  }
  if (outcome.refreshFailed) {
    notice = { kind: "failure", text: `${notice.text} ${labels.chatsImportRefreshFailed}` };
  }
  return notice;
}

const BASE64URL_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

function randomIdempotencyKey(): string {
  const bytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(bytes);
  let key = "";
  for (let index = 0; index < bytes.length; index += 3) {
    const first = bytes[index] ?? 0;
    const second = bytes[index + 1] ?? 0;
    const third = bytes[index + 2] ?? 0;
    key += BASE64URL_ALPHABET[first >> 2]!;
    key += BASE64URL_ALPHABET[((first & 3) << 4) | (second >> 4)]!;
    if (index + 1 < bytes.length) key += BASE64URL_ALPHABET[((second & 15) << 2) | (third >> 6)]!;
    if (index + 2 < bytes.length) key += BASE64URL_ALPHABET[third & 63]!;
  }
  return key;
}

function fileTitle(name: string): string | undefined {
  const stripped = name.replace(/\.(?:jsonl|json)$/iu, "").trim();
  return stripped.length > 0 ? stripped : undefined;
}

export function ChatImportButton({
  csrfToken,
  labels,
  onImported,
  onNotice,
}: Readonly<{
  csrfToken: string;
  labels: Messages;
  onImported?: () => void | Promise<void>;
  onNotice?: (notice: ChatImportNotice) => void;
}>): ReactElement {
  const inputRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [inlineNotice, setInlineNotice] = useState<ChatImportNotice | null>(null);
  const report = (notice: ChatImportNotice): void => {
    if (onNotice !== undefined) onNotice(notice);
    else setInlineNotice(notice);
  };

  const handleFiles = (input: HTMLInputElement): void => {
    const files = Array.from(input.files ?? []);
    if (files.length === 0 || busy) return;
    setBusy(true);
    void (async () => {
      let ok = 0;
      let messages = 0;
      let skipped = 0;
      let failed = 0;
      const failures: ChatImportFailure[] = [];
      try {
        for (const file of files) {
          try {
            const title = fileTitle(file.name);
            const result = await importChatFile(
              { jsonl: await file.text(), ...(title === undefined ? {} : { title }) },
              { csrfToken, idempotencyKey: randomIdempotencyKey() },
            );
            ok += 1;
            messages += result.importedMessageCount;
            skipped += result.skippedSystemCount;
          } catch (error) {
            failed += 1;
            failures.push({ file: file.name, reason: problemTextWithCode(labels.chatsImportFailed, error, labels) });
          }
        }
        let refreshFailed = false;
        if (ok > 0) {
          try {
            await onImported?.();
          } catch {
            refreshFailed = true;
          }
        }
        const notice = buildChatImportNotice(
          { total: files.length, ok, messages, skipped, failed, failures, refreshFailed },
          labels,
        );
        report(notice);
      } finally {
        setBusy(false);
        input.value = "";
        if (inputRef.current !== null) inputRef.current.value = "";
      }
    })();
  };

  return (
    <span className="chat-import-control">
      <input
        ref={inputRef}
        type="file"
        multiple
        accept=".jsonl,.json,application/json,text/plain"
        className="card-import-file-input"
        tabIndex={-1}
        aria-label={labels.chatsImportFileLabel}
        data-chat-import-file
        onChange={(event) => {
          const input = event.currentTarget;
          handleFiles(input);
        }}
      />
      <button
        type="button"
        className="small-button"
        data-testid="chat-import"
        disabled={busy}
        onClick={() => inputRef.current?.click()}
      >
        {labels.chatsImport}
      </button>
      {inlineNotice !== null && (
        <span
          role="status"
          className={`chat-import-notice ${inlineNotice.kind === "success" ? "success-text" : "error-text"}`}
        >
          {inlineNotice.text}
        </span>
      )}
    </span>
  );
}
