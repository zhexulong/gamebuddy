import { mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import {
  GAME_ADAPTER_MAX_FRAME_BYTES,
  GAME_ADAPTER_MESSAGE_DIRECTIONS,
  GAME_ADAPTER_PROTOCOL,
  GAME_ADAPTER_PROTOCOL_VERSION,
  GameAdapterSchemas,
} from "../dist-test/game-adapter-contract/contract.js";

const artifact = {
  schema: "gamebuddy.adapter.json-schema/v1",
  protocol: GAME_ADAPTER_PROTOCOL,
  protocolVersion: GAME_ADAPTER_PROTOCOL_VERSION,
  maxFrameBytes: GAME_ADAPTER_MAX_FRAME_BYTES,
  directions: GAME_ADAPTER_MESSAGE_DIRECTIONS,
  messages: GameAdapterSchemas,
};

const target = new URL("../src/game-adapter-contract/generated/game-adapter.schema.v1.json", import.meta.url);
mkdirSync(fileURLToPath(new URL(".", target)), { recursive: true });
writeFileSync(target, `${JSON.stringify(artifact, null, 2)}\n`, "utf8");
process.stdout.write(`wrote ${fileURLToPath(target)}\n`);
