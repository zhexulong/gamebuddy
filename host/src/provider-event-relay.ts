import type { AgentSessionEvent } from "@earendil-works/pi-coding-agent";

export type ProviderTraceEvent =
  | Readonly<{ type: "provider.request"; atMs: number }>
  | Readonly<{ type: "provider.first_token"; atMs: number; ttftMs: number | null }>
  | Readonly<{
      type: "provider.done";
      atMs: number;
      totalMs: number | null;
      stopReason: string | null;
      errorMessage: string | null;
    }>
  | Readonly<{
      type: "provider.retry";
      atMs: number;
      attempt: number;
      maxAttempts: number;
      delayMs: number;
      errorMessage: string;
    }>
  | Readonly<{
      type: "provider.retry_end";
      atMs: number;
      success: boolean;
      attempt: number;
      finalError: string | null;
    }>;

export type ProviderEventObserver = (event: ProviderTraceEvent) => void;

export function createProviderEventRelay(
  getObserver: () => ProviderEventObserver | undefined,
  now: () => number = () => Date.now(),
): (event: AgentSessionEvent) => void {
  let requestStartedAtMs: number | undefined;
  let firstTokenSeen = false;

  const emit = (payload: ProviderTraceEvent): void => {
    const observer = getObserver();
    if (observer === undefined) return;
    try {
      observer(payload);
    } catch {
      // Telemetry must never perturb the turn loop.
    }
  };

  return (event: AgentSessionEvent): void => {
    if (event.type === "turn_start") {
      requestStartedAtMs = now();
      firstTokenSeen = false;
      emit({ type: "provider.request", atMs: requestStartedAtMs });
      return;
    }
    if (event.type === "message_update" && !firstTokenSeen) {
      const role = (event.message as { role?: unknown } | undefined)?.role;
      if (role !== "assistant") return;
      firstTokenSeen = true;
      const atMs = now();
      emit({
        type: "provider.first_token",
        atMs,
        ttftMs: requestStartedAtMs === undefined ? null : atMs - requestStartedAtMs,
      });
      return;
    }
    if (event.type === "message_end") {
      const message = event.message as { role?: unknown; stopReason?: unknown; errorMessage?: unknown } | undefined;
      if (message?.role !== "assistant") return;
      const atMs = now();
      emit({
        type: "provider.done",
        atMs,
        totalMs: requestStartedAtMs === undefined ? null : atMs - requestStartedAtMs,
        stopReason: typeof message.stopReason === "string" ? message.stopReason : null,
        errorMessage: typeof message.errorMessage === "string" ? message.errorMessage : null,
      });
      requestStartedAtMs = undefined;
      firstTokenSeen = false;
      return;
    }
    if (event.type === "auto_retry_start") {
      emit({
        type: "provider.retry",
        atMs: now(),
        attempt: event.attempt,
        maxAttempts: event.maxAttempts,
        delayMs: event.delayMs,
        errorMessage: event.errorMessage,
      });
      return;
    }
    if (event.type === "auto_retry_end") {
      emit({
        type: "provider.retry_end",
        atMs: now(),
        success: event.success,
        attempt: event.attempt,
        finalError: event.finalError ?? null,
      });
    }
  };
}
