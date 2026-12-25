import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * WHY THE COMPANION LEFT, WHEN THE DRIVER ONLY SAYS `action_failed`.
 *
 * <p>
 * MEASURED 2026-12-07, three runs in a row: the driver answered `{"state":"action_failed"}` about
 * `paired_companion`, and the only place that said why was the AI client's own SMAPI log - a
 * `ai_player_control_pipe_reader_ended:EndOfStreamException` line, then the Host's `peer_disconnected`. Diagnosing that
 * took half an hour of log reading across two files, one of which is UTF-16, and the run's own record said nothing.
 * </p>
 *
 * <p>
 * TWO READINGS, KEPT APART: the control pipe ending is the AI player's own transport closing, and `peer_disconnected` is
 * the Host observing that player leave. They usually travel together, but a run that has only one of them is not the same
 * story, so both are reported by name.
 * </p>
 */
const CONTROL_PIPE_ENDED = /stage=ai_player_control_pipe_reader_ended:([A-Za-z][A-Za-z.]*Exception)/u;
const PEER_DISCONNECTED = /\[companion-status\] peer_disconnected;player=(-?\d+)/u;

/** SMAPI writes these logs as UTF-16LE with a BOM; reading them as UTF-8 yields a NUL between every character. */
function readMaybeUtf16(path) {
  const bytes = readFileSync(path);
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe)
    return bytes.toString("utf16le").replace(/\u0000/gu, "");
  return bytes.toString("utf8");
}

export function readCompanionDisconnect(runRoot) {
  if (typeof runRoot !== "string" || runRoot.length === 0) return null;
  const paths = {
    aiClient: join(runRoot, "probe", "logs", "ai-client.stdout.log"),
    hostLog: join(runRoot, "trace", "mod-log.txt"),
  };
  const read = {};
  for (const [name, path] of Object.entries(paths)) {
    if (!existsSync(path)) continue;
    try {
      read[name] = readMaybeUtf16(path);
    } catch {
      continue;
    }
  }
  const examined = Object.keys(read);
  if (examined.length === 0)
    return Object.freeze({
      verdict: "not_measured",
      detail: "no ai-client or host log under this run root",
      examined: 0,
    });

  const pipe = CONTROL_PIPE_ENDED.exec(read.aiClient ?? "");
  const peer = PEER_DISCONNECTED.exec(read.hostLog ?? "") ?? PEER_DISCONNECTED.exec(read.aiClient ?? "");
  if (pipe === null && peer === null) return Object.freeze({ verdict: null, detail: null, examined: examined.length });

  if (pipe !== null)
    return Object.freeze({
      verdict: `companion_control_pipe_ended:${pipe[1]}`,
      detail:
        peer === null
          ? "the Host never reported the peer leaving"
          : `the Host then reported peer_disconnected:${peer[1]}`,
      examined: examined.length,
    });
  return Object.freeze({
    verdict: `companion_disconnected:${peer[1]}`,
    detail: "the Host reported the peer leaving and no control-pipe ending was logged",
    examined: examined.length,
  });
}
