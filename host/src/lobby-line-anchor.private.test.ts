import assert from "node:assert/strict";
import test from "node:test";
import { playerInputFromLobbyLine } from "./event-pump.js";
import type { WorldFact } from "./event-pump-contracts.js";

function chatFact(payload: Record<string, unknown>): WorldFact {
  return {
    kind: "world_fact",
    semanticKind: "multiplayer_chat",
    eventId: "multiplayer_chat_12450_1",
    payload,
  } as unknown as WorldFact;
}

test("a lobby line carries the speaker's anchor at the moment they spoke", () => {
  const input = playerInputFromLobbyLine(
    chatFact({
      speaker: "MockPlayer",
      text: "蓝色箱子里有铜矿",
      textTruncated: false,
      addressedToThisPlayer: false,
      day: 2,
      speakerPlayerId: "1002",
      speakerLocation: "Farm",
      anchorTile: "64,14",
      anchorFacing: "right",
      anchorFacingTile: "65,14",
      anchorTick: "12450",
      sameLocationAsListener: "true",
    }),
    123456,
  );
  assert.ok(input);
  assert.equal(input.text, "蓝色箱子里有铜矿 [在 Farm (64,14) 面朝东 (65,14)]");
  for (const field of ["speakerLocation", "anchorTile", "anchorFacing", "anchorTick"]) {
    assert.equal(input.text.includes(field), false, `the sentence never prints field ${field}`);
  }
});

test("the anchor stays with that one line and does not leak into the next input", () => {
  const first = playerInputFromLobbyLine(
    chatFact({
      speaker: "MockPlayer",
      text: "看这一格",
      anchorTile: "64,14",
      anchorFacing: "right",
      anchorFacingTile: "65,14",
      anchorTick: "12450",
      speakerLocation: "Farm",
      sameLocationAsListener: "true",
    }),
    1,
  );
  const second = playerInputFromLobbyLine(chatFact({ speaker: "MockPlayer", text: "另一个问题" }), 2);
  assert.ok(first && second);
  assert.match(first.text, /\[在 Farm \(64,14\) 面朝东 \(65,14\)\]/u);
  assert.equal(second.text.includes("[在 "), false, "the anchor is consumed by the line that carried it");
});

test("unreadable anchor says not measured and cross-map is named", () => {
  const unread = playerInputFromLobbyLine(
    chatFact({ speaker: "MockPlayer", text: "这里", speakerLocation: "not_measured", anchorTile: "not_measured" }),
    1,
  );
  assert.ok(unread);
  assert.match(unread.text, /（位置未测）/u);
  const cross = playerInputFromLobbyLine(
    chatFact({
      speaker: "MockPlayer",
      text: "在农场",
      speakerLocation: "Farm",
      anchorTile: "64,14",
      anchorFacing: "left",
      anchorFacingTile: "63,14",
      anchorTick: "999",
      sameLocationAsListener: "false",
    }),
    2,
  );
  assert.ok(cross);
  assert.equal(cross.text, "在农场 [在 Farm (64,14) 面朝西 (63,14)（与你不同图）]");
});
