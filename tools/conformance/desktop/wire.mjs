/**
 * The Desktop's private wire as a PEER sees it: one spelling of every name this suite sends,
 * reads or asserts on.
 *
 * WHY THIS FILE EXISTS. The suite drives the installed launcher as a black box, so the harness
 * has to speak the desktop's own protocol. That makes every string below a fact about the
 * PRODUCT, held here once and read by both ends the suite owns (the runner that drives a case
 * and the mock Host that the launcher starts). Nothing here is read out of the product's Rust
 * desktop-tauri or Host sources at run time and nothing here is an assertion about them: it is
 * the wire the launcher publishes on its pipes and on its child's standard streams, spelled as a
 * language-neutral peer must spell it.
 *
 * FRAME CAPS. `FRAME_CAP_BYTES` is the Host stdout wire ceiling (`runtime_supervisor::MAX_WIRE_BYTES`,
 * 32 768 bytes including the terminating LF). The presentation-handoff pipe is bounded by
 * `handoff::MAX_FRAME_BYTES` (2 048 bytes) and the primary-intent pipe by
 * `instance::PRIMARY_INTENT_MAX_FRAME_BYTES` (512 bytes).
 */

/** Schema of the one-shot acknowledgement the Host writes on its own standard output. */
const HOST_BOOTSTRAP_SCHEMA = "gamebuddy-desktop-host-bootstrap/v1";

/** Schema of the one-shot presentation entry the Host publishes on its own pipe. */
const PRESENTATION_HANDOFF_SCHEMA = "gamebuddy-desktop-presentation-handoff/v1";

/** Schema of the root layout the bootstrap frame carries. */
const ROOT_LAYOUT_SCHEMA = "gamebuddy-windows-root-layout/v1";

/** Schema of the bounded channel a second invocation delivers an intent on. */
const PRIMARY_INTENT_SCHEMA = "gamebuddy-desktop-primary-intent/v1";

/** Host stdout wire frame ceiling, matching Rust `runtime_supervisor::MAX_WIRE_BYTES`, including the LF. */
export const FRAME_CAP_BYTES = 32_768;

/** Pipe the launcher creates for the Host's one presentation entry; suffixed with the bootstrap id. */
export const PRESENTATION_PIPE_PREFIX = "GameBuddy.DesktopPresentationHandoff.";

/** Pipe a second invocation addresses; suffixed with the Windows session id. */
export const PRIMARY_INTENT_PIPE_PREFIX = "GameBuddy.Desktop.PrimaryIntent.v1.";

/** The Host's own exit diagnostic, written under the operational root as `host-exit-<utc>-<pid>.json`. */
export const HOST_EXIT_RECORD = Object.freeze({
  directory: "host-exit",
  schema: "gamebuddy-desktop-host-exit-record/v1",
  fileNamePrefix: "host-exit-",
  fileNameSuffix: ".json",
});

/** Where the harness leaves the scenario a case's mock Host reads, under the layout's operational root. */
export const SCENARIO_FILE = "scenario.json";

/**
 * The facts a mock Host writes to its transcript, one JSON document per line.
 *
 * The mock Host is handed this whole map in its scenario (`facts`), so the names live here and
 * nowhere else: the child prints `facts.helloAccepted`, the runner asserts on `facts.helloAccepted`.
 */
export const FACTS = Object.freeze({
  hostStarted: "host_started",
  bootstrapFrame: "bootstrap_frame_read",
  helloAccepted: "hello_accepted",
  helloRefused: "hello_refused",
  oversizedHelloWritten: "oversized_hello_written",
  oversizedConnectionClosed: "oversized_connection_closed",
  oversizedConnectionHeld: "oversized_connection_held",
  acknowledgmentWritten: "acknowledgment_written",
  handoffRefused: "handoff_refused",
  commandWritten: "command_written",
  controlClosed: "control_closed",
  reconnectAttempted: "reconnect_attempted",
  reconnected: "reconnected",
  controlEndOfStream: "control_end_of_stream",
  environment: "environment",
  hostExiting: "host_exiting",
});

/**
 * The behaviours a case can ask of its mock Host. Each one is a peer's behaviour, not a product
 * operation: the launcher is judged on how it answers, never on what it is told to do.
 */
export const BEHAVIOURS = Object.freeze({
  standard: "standard",
  oversizedHello: "oversized-hello",
  eofThenReauthenticate: "eof-then-reauthenticate",
  malformedThenReauthenticate: "malformed-then-reauthenticate",
  hang: "hang",
  environment: "environment",
});

/** The acknowledgement the launcher accepts as readiness, with the two numbers a quit is bounded by. */
export function acknowledgmentFrame({
  bootstrapId,
  generation,
  inventoryDigest,
  runtimeAdmissionSha256,
  drainDeadlineMs,
  stepHangDeadlineMs,
}) {
  return {
    schema: HOST_BOOTSTRAP_SCHEMA,
    protocolVersion: 1,
    status: "accepted",
    bootstrapId,
    generation,
    inventoryDigest,
    runtimeAdmissionSha256,
    rootLayoutSchema: ROOT_LAYOUT_SCHEMA,
    drainDeadlineMs,
    stepHangDeadlineMs,
  };
}

/**
 * The presentation entry the harness publishes on purpose: an entry the product must refuse,
 * because a launch whose Host is a harness must never open the player's browser.
 */
export function refusedPresentationFrame({ bootstrapId }) {
  return {
    schema: PRESENTATION_HANDOFF_SCHEMA,
    protocolVersion: 1,
    bootstrapId,
    launchUrl: "https://conformance.invalid/not-a-loopback-entry",
  };
}

/** The bounded frame a second invocation may deliver, and the only two intents it has. */
export const PRIMARY_INTENTS = Object.freeze(["open", "focus"]);

export function primaryIntentFrame(intent) {
  return { schema: PRIMARY_INTENT_SCHEMA, protocolVersion: 1, intent };
}
