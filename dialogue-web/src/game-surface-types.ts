export type GenericGameSurfaceStatus =
  | "connected"
  | "idle"
  | "active"
  | "stopping"
  | "disconnected"
  | "setup_required"
  | "attached_external_host_active";

export type GenericActionAuthority = "available" | "paused" | "read_only" | "unavailable" | "external_host";

export type ShellOwnership = "spawned" | "attached";

export type EmbeddingStatus = "ready" | "degraded" | "disabled";

export interface GenericGameSurfaceStateV1 {
  readonly integrationId: string;
  readonly displayName: string;
  readonly status: GenericGameSurfaceStatus;
  readonly actionAuthority: GenericActionAuthority;
  readonly capabilities: readonly string[];
  readonly latestOutcome: string | null;
  readonly hasSettings?: boolean;
  readonly shellOwnership?: ShellOwnership;
  readonly embeddingStatus?: EmbeddingStatus;
}
