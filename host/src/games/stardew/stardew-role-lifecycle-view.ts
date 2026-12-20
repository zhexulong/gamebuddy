import type { StardewCompatibilityStatus } from "./stardew-compatibility.js";

export type StardewAiClientLastStopOutcome = "none" | "identity_unverified" | "termination_failed";

export type StardewPlayerHostSlot =
  | Readonly<{ state: "not_started"; ownership: "none" }>
  | Readonly<{ state: "pending"; ownership: "gamebuddy_direct_spawn" }>
  | Readonly<{ state: "awaiting_attestation"; ownership: "gamebuddy_direct_spawn" }>
  | Readonly<{ state: "attested"; ownership: "gamebuddy_direct_spawn" }>
  | Readonly<{ state: "stopped"; ownership: "gamebuddy_direct_spawn" }>
  | Readonly<{ state: "unknown"; ownership: "player_external" }>
  | Readonly<{ state: "unavailable"; ownership: "player_external" }>
  | Readonly<{
      state: "authenticated";
      ownership: "player_external";
      compatibility: StardewCompatibilityStatus;
      attachmentAllowed: boolean;
    }>;

export type StardewAiClientSlot =
  | Readonly<{ state: "not_started"; ownership: "none" }>
  | Readonly<{
      state: "awaiting_attestation";
      ownership: "gamebuddy_direct_spawn";
      lastStopOutcome: StardewAiClientLastStopOutcome;
    }>
  | Readonly<{ state: "stopped"; ownership: "gamebuddy_direct_spawn" }>;

export type StardewRoleLifecycleView = Readonly<{
  schemaVersion: 1;
  playerHost: StardewPlayerHostSlot;
  aiClient: StardewAiClientSlot;
}>;

export type StardewRoleLifecycleReader = Readonly<{
  readRoleLifecycleView(): Promise<StardewRoleLifecycleView>;
}>;
