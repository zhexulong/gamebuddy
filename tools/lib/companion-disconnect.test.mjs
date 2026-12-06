import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { readCompanionDisconnect } from "./companion-disconnect.mjs";

/**
 * THE RUN SHOULD SAY WHY THE COMPANION LEFT.
 *
 * Measured 2026-12-07: three runs answered only `{"state":"action_failed"}`, and the reason lived in the AI client's SMAPI
 * log (`ai_player_control_pipe_reader_ended:EndOfStreamException`) plus the Host's `peer_disconnected`, one of the two files
 * being UTF-16.
 */

const staged = () => {
  const root = mkdtempSync(join(tmpdir(), "companion-disconnect-"));
  mkdirSync(join(root, "probe", "logs"), { recursive: true });
  mkdirSync(join(root, "trace"), { recursive: true });
  return root;
};

const utf16 = (text) => Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, "utf16le")]);

test("the control pipe ending is named even when the driver only said action_failed", () => {
  const root = staged();
  try {
    writeFileSync(
      join(root, "probe", "logs", "ai-client.stdout.log"),
      utf16(
        "[GameBuddy] GameBuddy native chat ingress stage=navigation_observe_response_flushed.\n" +
          "[GameBuddy] GameBuddy native chat ingress stage=ai_player_control_pipe_reader_ended:EndOfStreamException:Attempted to read past the end of the stream..\n",
      ),
    );
    writeFileSync(
      join(root, "trace", "mod-log.txt"),
      "[05:42:40 TRACE GameBuddy] [companion-status] peer_disconnected;player=-6502229439982516927;bound=True;state=Disconnected\n",
    );
    const read = readCompanionDisconnect(root);
    assert.equal(read.verdict, "companion_control_pipe_ended:EndOfStreamException");
    assert.match(read.detail, /peer_disconnected:-6502229439982516927/u);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a Host that saw the peer leave without a pipe ending is a different reading", () => {
  const root = staged();
  try {
    writeFileSync(join(root, "probe", "logs", "ai-client.stdout.log"), "nothing to see\n");
    writeFileSync(
      join(root, "trace", "mod-log.txt"),
      "[05:42:40 TRACE GameBuddy] [companion-status] peer_disconnected;player=1001;bound=True;state=Disconnected\n",
    );
    const read = readCompanionDisconnect(root);
    assert.equal(read.verdict, "companion_disconnected:1001");
    assert.match(read.detail, /no control-pipe ending/u);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a healthy run answers null, and a run with no logs answers not_measured", () => {
  const root = staged();
  try {
    writeFileSync(join(root, "probe", "logs", "ai-client.stdout.log"), "all quiet\n");
    assert.equal(readCompanionDisconnect(root).verdict, null);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
  const empty = mkdtempSync(join(tmpdir(), "companion-disconnect-empty-"));
  try {
    assert.equal(readCompanionDisconnect(empty).verdict, "not_measured");
    assert.equal(readCompanionDisconnect(""), null);
  } finally {
    rmSync(empty, { recursive: true, force: true });
  }
});
