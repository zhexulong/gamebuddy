import { useEffect, useState } from "react";
import type { Messages } from "../i18n";
import type { ManagementPipelineApi, MemoryReadV1 } from "../management-pipeline-api";
import type { MemoryView } from "./management-panels";

export function memoryViewOf(result: MemoryReadV1): MemoryView {
  const sharedPremises = result.sharedPremises ?? [];
  return result.memories.length === 0
    ? {
        kind: "empty",
        projectionRevision: result.projectionRevision,
        chapters: result.chapters,
        sharedPremises,
        notes: result.notes,
      }
    : {
        kind: "ready",
        rows: result.memories,
        projectionRevision: result.projectionRevision,
        chapters: result.chapters,
        sharedPremises,
        notes: result.notes,
      };
}

export function useMemoryCurate({
  api,
  csrfToken,
  labels,
  onRefreshAfterCurate,
  onNotice,
  formatError,
}: Readonly<{
  api: ManagementPipelineApi;
  csrfToken: string;
  labels: Messages;
  onRefreshAfterCurate: () => Promise<void>;
  onNotice: (notice: Readonly<{ kind: "success" | "failure"; text: string }>) => void;
  formatError: (error: unknown) => string;
}>) {
  const [curating, setCurating] = useState(false);
  const [autoCurate, setAutoCurate] = useState<{ revision: number; autoEnabled: boolean } | null>(null);
  const [autoCurateSaving, setAutoCurateSaving] = useState(false);

  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const pref = await api.readMemoryCuratePreference();
        if (active) setAutoCurate(pref);
      } catch {
        if (active) setAutoCurate(null);
      }
    })();
    return () => {
      active = false;
    };
  }, [api]);

  const handleCurate = (): void => {
    if (curating) return;
    setCurating(true);
    void (async () => {
      try {
        const result = await api.curateMemories(csrfToken);
        if (result.status === "completed") {
          await onRefreshAfterCurate();
          onNotice({
            kind: "success",
            text: labels.memoryCurateDone
              .replace("{{merged}}", String(result.merged))
              .replace("{{archived}}", String(result.archived))
              .replace("{{deleted}}", String(result.deleted)),
          });
        } else if (result.status === "not_applicable") {
          onNotice({ kind: "success", text: labels.memoryCurateNoWork });
        } else if (result.status === "busy") {
          onNotice({ kind: "failure", text: labels.memoryCurateBusy });
        } else if (result.status === "unavailable") {
          onNotice({ kind: "failure", text: labels.memoryCurateUnavailable });
        } else {
          onNotice({
            kind: "failure",
            text: result.detail ? `${labels.failure}: ${result.detail}` : labels.failure,
          });
        }
      } catch (error) {
        onNotice({ kind: "failure", text: formatError(error) });
      } finally {
        setCurating(false);
      }
    })();
  };

  const handleToggleAutoCurate = (autoEnabled: boolean): void => {
    if (autoCurate === null || autoCurateSaving || autoEnabled === autoCurate.autoEnabled) return;
    setAutoCurateSaving(true);
    void (async () => {
      try {
        setAutoCurate(
          await api.updateMemoryCuratePreference({ expectedRevision: autoCurate.revision, autoEnabled }, csrfToken),
        );
      } catch (error) {
        try {
          setAutoCurate(await api.readMemoryCuratePreference());
        } catch {
          // Keep current state on re-read failure.
        }
        onNotice({ kind: "failure", text: formatError(error) });
      } finally {
        setAutoCurateSaving(false);
      }
    })();
  };

  return {
    curating,
    autoCurateEnabled: autoCurate?.autoEnabled ?? null,
    autoCurateSaving,
    handleCurate,
    handleToggleAutoCurate,
  };
}
