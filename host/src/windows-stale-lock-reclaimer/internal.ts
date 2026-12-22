import type { ChildProcess } from "node:child_process";

import { assertNever } from "../assert-never.js";

export type WindowsStaleLockReclaimerCapability = object;
export type SpawnHelper = (command: string, args: readonly string[]) => ChildProcess;
export type ReclaimerState = Readonly<{
  spawnHelper: SpawnHelper;
  executable: string;
  reclaimOnNonWindows?: boolean;
}>;

const capabilities = new WeakSet<object>();
const states = new WeakMap<object, ReclaimerState>();

export function createReclaimerCapability(state: ReclaimerState): WindowsStaleLockReclaimerCapability {
  const capability = Object.freeze({});
  capabilities.add(capability);
  states.set(capability, state);
  return capability;
}

export function reclaimerState(
  capability: WindowsStaleLockReclaimerCapability | undefined,
): ReclaimerState | undefined {
  return capability === undefined || !capabilities.has(capability) ? undefined : states.get(capability);
}

export type ReclaimerSessionPhase = "absent" | "ready" | "busy" | "terminating";
export type ReclaimerSessionEvent =
  | "operation_requested"
  | "response_received"
  | "invalid_output"
  | "timeout"
  | "child_error"
  | "stdin_error"
  | "child_close"
  | "cleanup_deadline"
  | "shutdown_requested";

/**
 * The one explicit transition table for the helper-process session owned by a
 * capability. A row lists every event that phase accepts; `undefined` is an
 * illegal transition, and the session refuses it with the named
 * `windows_stale_lock_reclaimer_illegal_transition:<from>:<event>` code.
 *
 * `absent` has no process. `ready` owns one verified process awaiting a
 * request. `busy` owns one process with exactly one pending request. `terminating`
 * owns a process being killed after a bounded failure and holds the pending
 * request until close or the cleanup deadline; no next request starts before
 * the process is gone.
 */
export function transitionReclaimerSession(
  from: ReclaimerSessionPhase,
  event: ReclaimerSessionEvent,
): ReclaimerSessionPhase | undefined {
  switch (from) {
    case "absent":
      return event === "operation_requested" ? "busy" : undefined;
    case "ready":
      switch (event) {
        case "operation_requested":
          return "busy";
        case "invalid_output":
        case "child_error":
        case "stdin_error":
        case "shutdown_requested":
          return "terminating";
        case "child_close":
          return "absent";
        case "timeout":
        case "cleanup_deadline":
        case "response_received":
          return undefined;
        default:
          return assertNever(event);
      }
    case "busy":
      switch (event) {
        case "response_received":
          return "ready";
        case "invalid_output":
        case "timeout":
        case "child_error":
        case "stdin_error":
          return "terminating";
        case "child_close":
          return "absent";
        case "operation_requested":
        case "cleanup_deadline":
        case "shutdown_requested":
          return undefined;
        default:
          return assertNever(event);
      }
    case "terminating":
      switch (event) {
        case "child_close":
        case "cleanup_deadline":
          return "absent";
        case "operation_requested":
        case "response_received":
        case "invalid_output":
        case "timeout":
        case "child_error":
        case "stdin_error":
        case "shutdown_requested":
          return undefined;
        default:
          return assertNever(event);
      }
    default:
      return assertNever(from);
  }
}
