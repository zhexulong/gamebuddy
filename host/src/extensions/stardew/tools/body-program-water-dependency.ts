/**
 * Derives watering-can consumers (declared `consumes:watering_can_water` effect) and producers (declared
 * `watering_can` tool actions that are not consumers) so body-program dependencies stay coupled to action metadata.
 */

export const WATERING_CAN_CLAIM_CATEGORY = "watering_can";
const WATERING_CAN_WATER_EFFECT_SUBJECT = "watering_can_water";

export type WaterActionShape = Readonly<{
  actionId: string;
  toolRequirement: Readonly<{ declared: boolean; category?: string | null }>;
  effects: readonly Readonly<{ class: string; subject: string }>[];
}>;

export type WaterDependencyState = Readonly<{
  waterConsumerActionIds: ReadonlySet<string>;
  waterProducerActionIds: ReadonlySet<string>;
  nodes: readonly Readonly<{ actionId: string; nodeId: string }>[];
}>;

/** Partitions published plan actions into watering-can water consumers and refill producers. */
export function planWaterActionPopulation(actions: readonly WaterActionShape[]): Readonly<{
  consumers: ReadonlySet<string>;
  producers: ReadonlySet<string>;
}> {
  const consumers = new Set(
    actions
      .filter((action) =>
        action.effects.some(
          (effect) => effect.class === "consumes" && effect.subject === WATERING_CAN_WATER_EFFECT_SUBJECT,
        ),
      )
      .map((action) => action.actionId),
  );
  const producers = new Set(
    actions
      .filter(
        (action) =>
          action.toolRequirement.declared &&
          action.toolRequirement.category === WATERING_CAN_CLAIM_CATEGORY &&
          !consumers.has(action.actionId),
      )
      .map((action) => action.actionId),
  );
  return Object.freeze({ consumers, producers });
}

/** Returns the node ID of the most recent emitted water-producer action, or undefined if none precedes this step. */
export function planNearestWaterProducerNode(state: WaterDependencyState): string | undefined {
  for (let index = state.nodes.length - 1; index >= 0; index -= 1) {
    const candidate = state.nodes[index]!;
    if (state.waterProducerActionIds.has(candidate.actionId)) return candidate.nodeId;
  }
  return undefined;
}

/** Returns the upstream water-producer node ID required when `action` consumes watering-can water. */
export function planWaterProviderNode(action: WaterActionShape, state: WaterDependencyState): string | undefined {
  if (!state.waterConsumerActionIds.has(action.actionId)) return undefined;
  return planNearestWaterProducerNode(state);
}
