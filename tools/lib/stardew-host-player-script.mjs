import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { gameClockMs } from "./stardew-player-probe-driver.mjs";
import { renameWithWindowsRetry } from "./paired-companion-coop-interaction.mjs";

/**
 * THE HOST PLAYER'S STEP CHANNEL: one script document the fixture performs and one record stream it writes back.
 *
 * <p>
 * WHY IT IS ITS OWN MODULE. It used to live inside `run-stardew-native-local-player-paired-companion-live-run.mjs`, which
 * is 205 KB, so every runner that imported two helpers pulled that entire file - and the source projection reads every
 * runner's imports, which is what pushed `runner_sources` over its 2 MiB budget
 * (`stardew_action_source_projection_source_too_large:runner_sources:2710366>2097152`, measured 2026-12-08). The channel
 * is a fact about the fixture, not about that runner, and it is small.
 * </p>
 *
 * <p>
 * A WAIT IS MATCHED BY POSITION, NOT BY STEP ID AND NOT BY "THE FILE CHANGED". Every slice appends to the same document, so
 * a wait keyed on the step's name would be satisfied by the previous slice's record the instant it started. `seqs` is what
 * the writer handed back, so a stale record cannot match.
 * </p>
 */

export const HOST_PLAYER_SCRIPT_SCHEMA = "gamebuddy-host-player-script/v2";

/**
 * Reset and seed an empty valid host-player script + records pair before launching Stardew.
 * Both `stardew-live-action-paired` and `run-stardew-multiplayer-live-loop` call this so A-host never expires its
 * 15s DocumentReadGrace (`script_absent`) while A-ai-client and Pi are still booting.
 */
export function preparePairedHostPlayerChannel({ hostPlayerScript, hostPlayerScriptRecords }) {
  for (const channelPath of [hostPlayerScript, hostPlayerScriptRecords]) {
    if (typeof channelPath !== "string" || channelPath.length === 0) continue;
    mkdirSync(dirname(channelPath), { recursive: true });
    try {
      unlinkSync(channelPath);
    } catch {
      // Absent is already clean.
    }
  }
  if (typeof hostPlayerScript === "string" && hostPlayerScript.length > 0) {
    writeFileSync(
      hostPlayerScript,
      `${JSON.stringify({ schema: HOST_PLAYER_SCRIPT_SCHEMA, sealed: false, steps: [] })}\n`,
      "utf8",
    );
  }
  if (typeof hostPlayerScriptRecords === "string" && hostPlayerScriptRecords.length > 0) {
    writeFileSync(hostPlayerScriptRecords, "", "utf8");
  }
}

/** Return the first channel-stop rejection recorded by HostPlayerScriptChannel, or null when alive. */
export function readHostPlayerScriptRefusal(recordsPath) {
  return (
    readHostPlayerRecords(recordsPath).find((record) => record.action === "script" && record.state === "rejected") ??
    null
  );
}

/** Appends steps only when the host player script channel is alive; returns a stopped-channel result otherwise. */
export function appendHostPlayerScriptIfAlive(path, recordsPath, steps, options = {}) {
  const channelRefusal = readHostPlayerScriptRefusal(recordsPath);
  if (channelRefusal !== null) {
    return Object.freeze({
      ok: false,
      reason: `host_player_script_stopped:${channelRefusal.reasonCode ?? "rejected"}`,
      seqs: Object.freeze([]),
    });
  }
  return appendHostPlayerScript(path, steps, options);
}

/** Attributes an aborted HostPlayerScriptChannel to the channel refusal rather than companion silence. */
export function hostPlayerScriptStoppedReply({ speak = null, recordsPath = null } = {}) {
  if (
    speak?.ok === false &&
    typeof speak.reason === "string" &&
    speak.reason.startsWith("host_player_script_stopped:")
  ) {
    return Object.freeze({ arrived: false, text: null, reasonCode: speak.reason });
  }
  const refusal = readHostPlayerScriptRefusal(recordsPath);
  if (refusal !== null) {
    return Object.freeze({
      arrived: false,
      text: null,
      reasonCode: `host_player_script_stopped:${refusal.reasonCode ?? "rejected"}`,
    });
  }
  return null;
}

const arrayOf = (value) => (Array.isArray(value) ? value : []);

/**
 * Append steps to the channel. A SEALED DOCUMENT REFUSES THE APPEND BY NAME: `sealed` is the fixture saying it will append
 * no more, and the Mod stops reading the file when it sees one - so a step written past it would be performed by nobody.
 */
export function appendHostPlayerScript(path, steps, { sealed = false } = {}) {
  if (typeof path !== "string" || path.length === 0)
    return Object.freeze({ ok: false, reason: "host_player_script_not_configured", seqs: Object.freeze([]) });
  const existing = readHostPlayerScriptDocument(path);
  if (existing.reason !== null) return Object.freeze({ ok: false, reason: existing.reason, seqs: Object.freeze([]) });
  if (existing.sealed === true)
    return Object.freeze({ ok: false, reason: "host_player_script_sealed", seqs: Object.freeze([]) });
  const appended = arrayOf(steps).map((step, offset) =>
    Object.freeze({ ...step, seq: existing.steps.length + offset + 1 }),
  );
  const staging = `${path}.writing`;
  writeFileSync(
    staging,
    `${JSON.stringify({ schema: HOST_PLAYER_SCRIPT_SCHEMA, sealed, steps: [...existing.steps, ...appended] }, null, 2)}\n`,
  );
  renameWithWindowsRetry(staging, path, { rename: renameSync });
  return Object.freeze({ ok: true, reason: null, seqs: Object.freeze(appended.map((step) => step.seq)) });
}

/** The fixture saying it will append no more. */
export function sealHostPlayerScript(path) {
  return appendHostPlayerScript(path, [], { sealed: true });
}

/** The document as it stands, or the reason it cannot be extended. A missing file is an empty document, not an error. */
function readHostPlayerScriptDocument(path) {
  let text;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    return { steps: [], sealed: false, reason: null };
  }
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { steps: [], sealed: false, reason: "host_player_script_unreadable" };
  }
  if (parsed?.schema !== HOST_PLAYER_SCRIPT_SCHEMA)
    return { steps: [], sealed: false, reason: "host_player_script_schema_mismatch" };
  if (!Array.isArray(parsed.steps)) return { steps: [], sealed: false, reason: "host_player_script_steps_missing" };
  return { steps: parsed.steps, sealed: parsed.sealed === true, reason: null };
}

/** One record the channel wrote, normalised into the field names a receipt is read by. */
export function normalizeHostRecord(payload) {
  const tile =
    Number.isInteger(payload?.x) && Number.isInteger(payload?.y)
      ? Object.freeze({ x: payload.x, y: payload.y, source: "host_player_record" })
      : null;
  return Object.freeze({
    seq: Number.isSafeInteger(payload?.seq) ? payload.seq : null,
    stepId: typeof payload?.stepId === "string" ? payload.stepId : null,
    action: typeof payload?.action === "string" ? payload.action : "unknown",
    state: payload?.state ?? "unknown",
    reasonCode: payload?.reasonCode ?? null,
    location: typeof payload?.location === "string" ? payload.location : null,
    targetTile: tile,
    tGameMs: gameClockMs(payload?.timeOfDay),
    dayOfMonth: Number.isSafeInteger(payload?.dayOfMonth) ? payload.dayOfMonth : null,
    detail: typeof payload?.detail === "string" ? payload.detail : null,
  });
}

/** The records as written. A line that cannot be parsed is reported as one unreadable record, not dropped. */
export function readHostPlayerRecords(path) {
  if (typeof path !== "string" || path.length === 0) return [];
  let text;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    return [];
  }
  const records = [];
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (trimmed.length === 0) continue;
    try {
      records.push(normalizeHostRecord(JSON.parse(trimmed)));
    } catch {
      records.push(
        Object.freeze({
          seq: null,
          stepId: null,
          action: "records",
          state: "unreadable",
          reasonCode: "host_player_record_unreadable",
          location: null,
          targetTile: null,
          tGameMs: null,
          dayOfMonth: null,
          detail: trimmed.slice(0, 200),
        }),
      );
    }
  }
  return records;
}

/**
 * Wait until the channel has settled the steps THIS slice appended, or the slice's budget runs out.
 *
 * A CHANNEL-LEVEL REFUSAL ends the wait at once and travels with the records: the channel is finished, no further step
 * will ever settle, and a slice that waited out its budget instead would report its own clock as the finding.
 */
export async function awaitHostPlayerRecords({ path, seqs = [], timeoutMs, now = () => Date.now(), pollMs = 250 }) {
  const wanted = arrayOf(seqs);
  const deadline = now() + timeoutMs;
  while (true) {
    const all = readHostPlayerRecords(path);
    const own = all.filter((record) => record.seq !== null && wanted.includes(record.seq));
    const refusal = all.find((record) => record.action === "script" && record.state === "rejected") ?? null;
    if (refusal !== null) return { records: [...own, refusal], timedOut: false };
    if (wanted.every((seq) => own.some((record) => record.seq === seq))) return { records: own, timedOut: false };
    if (now() >= deadline) return { records: own, timedOut: true };
    await new Promise((resolveDelay) => setTimeout(resolveDelay, pollMs));
  }
}
