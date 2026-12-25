export const PROBE_MOD_VERSION = "0.1.0";
export const PROBE_INTEGRATION_ID = "gamebuddy_luanti_probe";
export const PROBE_ADAPTER_VERSION = "0.1.0";
export const EXPECTED_ENGINE_VERSION = "5.18.1";
export const PROBE_SAVE_ID = "probe_save_1";
export const PROBE_WORLD_ID = "probe_world";
export const PROBE_PLAYER_ID = "probe_player";

export const CLAIM_TUPLE = Object.freeze({
  integrationId: PROBE_INTEGRATION_ID,
  saveId: PROBE_SAVE_ID,
  worldId: PROBE_WORLD_ID,
  playerId: PROBE_PLAYER_ID,
  gameVersion: EXPECTED_ENGINE_VERSION,
  modVersion: PROBE_MOD_VERSION,
});

export const SUPPORTED_CAPABILITIES = Object.freeze({
  session: 1,
  action: 1,
  observation: 1,
  speech: 1,
});

export const LIMITS = Object.freeze({ maxActionArgsBytes: 4096, maxSpeechChars: 1024 });
export const CATALOG_LIMITS = Object.freeze({ maxConcurrentActions: 1, maxInputBytes: 4096 });

export const POSITION_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["x", "y", "z"],
  properties: {
    x: { type: "number" },
    y: { type: "number" },
    z: { type: "number" },
  },
};

const INTEGER_COORD = { type: "integer", minimum: -31000, maximum: 31000 };

export const OBSERVATION_KINDS = Object.freeze([
  {
    kind: "world_node",
    parameters: {
      type: "object",
      additionalProperties: false,
      required: ["x", "y", "z"],
      properties: { x: INTEGER_COORD, y: INTEGER_COORD, z: INTEGER_COORD },
    },
    result: {
      type: "object",
      additionalProperties: false,
      required: [
        "position",
        "name",
        "param1",
        "param2",
        "registered",
        "walkable",
        "buildable_to",
        "drawtype",
        "stone_group",
      ],
      properties: {
        position: POSITION_SCHEMA,
        name: { type: "string" },
        param1: { type: "integer" },
        param2: { type: "integer" },
        registered: { type: "boolean" },
        walkable: { type: "boolean" },
        buildable_to: { type: "boolean" },
        drawtype: { type: "string" },
        stone_group: { type: "integer" },
      },
    },
  },
]);

export const ACTIONS = Object.freeze([
  {
    id: "place_node",
    version: 1,
    title: "Place a node",
    description: "Place a registered node at an integer world position and verify the native set_node postcondition.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["x", "y", "z", "node"],
      properties: {
        x: INTEGER_COORD,
        y: INTEGER_COORD,
        z: INTEGER_COORD,
        node: { type: "string", minLength: 1, maxLength: 128 },
      },
    },
    resultSchema: {
      type: "object",
      additionalProperties: false,
      required: ["position", "before", "after", "changed"],
      properties: {
        position: POSITION_SCHEMA,
        before: { type: "string" },
        after: { type: "string" },
        changed: { type: "boolean" },
      },
    },
    policyTags: ["world_mutation"],
  },
  {
    id: "move_entity",
    version: 1,
    title: "Move probe entity",
    description: "Spawn or move the probe entity to a target position and verify its native position postcondition.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["from", "to"],
      properties: { from: POSITION_SCHEMA, to: POSITION_SCHEMA },
    },
    resultSchema: {
      type: "object",
      additionalProperties: false,
      required: ["from", "to", "actual", "entityName"],
      properties: {
        from: POSITION_SCHEMA,
        to: POSITION_SCHEMA,
        actual: POSITION_SCHEMA,
        entityName: { type: "string" },
      },
    },
    policyTags: ["world_mutation", "entity_mutation"],
  },
]);
