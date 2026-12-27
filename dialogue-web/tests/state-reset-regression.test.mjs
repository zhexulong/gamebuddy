// source-invariant: guards M-4 (Timeline chat-switch reset) and M-8 (API key cleared on provider switch)
// source-expiry: 2027-06-30 — replace with component render tests when jsdom/RTL harness is adopted
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

const COMPONENTS = join(import.meta.dirname, "..", "src", "components");

test("state-reset.1: Timeline is keyed by chatHandle so scroll/anchor state resets on chat switch (M-4)", () => {
  const src = readFileSync(join(COMPONENTS, "ChatSurface.tsx"), "utf8");
  assert.match(
    src,
    /<Timeline\s+key=\{`timeline:\$\{chatHandle \?\? "no-chat"\}`\}/u,
    "Timeline must be keyed by chatHandle to prevent stale scroll anchors across chat switches",
  );
});

test("state-reset.2: ConnectionSettingsPanel clears apiKey whenever providerId changes (M-8)", () => {
  const src = readFileSync(join(COMPONENTS, "management-panels.tsx"), "utf8");
  assert.match(
    src,
    /if \(nextProviderId !== providerId\.value\) setApiKey\(""\);/u,
    "changing the provider dropdown must clear apiKey so secrets never cross-bind",
  );
  assert.match(
    src,
    /if \(providerId\.value !== escapeHatch\.providerId\) setApiKey\(""\);/u,
    "switching to the custom local preset from another provider must clear apiKey",
  );
});
