export type RelationalStance = "none" | "unresolved" | "softened";

export const RELATIONAL_STANCE_GUARD_REASON = "relational_stance_guarded_no_unrequested_chore_batch" as const;

export const GUARDED_POLICY_ALWAYS_ALLOWED_ACTION_IDS = Object.freeze([
  "sleep",
  "dismiss_modal",
  "respond_level_up",
  "use_item",
  "enter_exit",
  "navigate_to_destination",
  "move_to_tile",
  "stand_up",
  "sit_seat",
  "express_emote",
  "face_direction",
] as const);

const ALWAYS_ALLOWED_ACTION_IDS: ReadonlySet<string> = new Set<string>(GUARDED_POLICY_ALWAYS_ALLOWED_ACTION_IDS);

const EXPLICIT_CHORE_NEGATION =
  /(?:不用|别|不要|甭|不必|先别|不许|禁止|别再|别去|不要去)[^。！？!?\n]{0,16}(?:帮|干|做|去|浇|收|种|砍|清|弄|农活)|\b(?:don'?t|do\s+not|never|stop|quit|no\s+need\s+to)\b[^.!?\n]{0,32}\b(?:water|watering|plant|planting|harvest|harvesting|till|tilling|hoe|hoeing|weed|weeding|chop|chopping|clear|clearing|feed|feeding|pet|petting|collect|collecting|load|loading|inspect|inspecting|clean|cleaning|refill|refilling|cut|cutting|break|breaking|pick|picking|dig|digging|shake|shaking|sweep|sweeping|chore|chores|farm\s*work)\b/iu;

const RETROSPECTIVE_OR_RHETORICAL_CHORE_QUESTION =
  /(?:你|您)[^。！？!?\n]{0,24}(?:完|过|已经|都)[^。！？!?\n]{0,12}(?:了|啦|着)?[^。！？!?\n]{0,8}(?:吗|嘛|么|呢|[？?])|(?:你|您)[^。！？!?\n]{0,24}(?:收|浇|种|砍|清|干|做|弄|摘|喂|捡|除|挖|砸|翻|打|整|犁|采|割)(?:了|过|的)[^。！？!?\n]{0,12}(?:什么|啥|哪|吗|嘛|么|呢|[？?])|(?:你|您)[^。！？!?\n]{0,24}的(?:什么|啥)|(?:浇|收|种|砍|清|干|做|弄|摘|喂|捡|除|挖|砸|翻|打|整|犁|采|割)完(?:了|啦)?[^。！？!?\n]{0,6}(?:吗|嘛|么|呢|[？?])|(?:刚才|刚刚|白天|昨天|昨晚|早上)[^。！？!?\n]{0,16}(?:浇|收|种|砍|清|干|做|弄|摘|喂|捡|除|挖|砸|翻|打|整|犁|采|割)|\b(?:did|have|has|had|were|was|are|is|do|does)\s+(?:you|u)\b|\byou(?:'ve|'d|\s+have|\s+had)?\s+(?:already\s+|just\s+|yet\s+)?(?:watered|planted|harvested|tilled|hoed|weeded|chopped|cleared|fed|petted|collected|loaded|inspected|cleaned|refilled|cut|broken|picked|dug|shaken|swept|processed)\b|\bwhat\s+(?:did|have)\s+you\s+(?:water|plant|harvest|till|hoe|weed|chop|clear|feed|pet|collect|load|inspect|clean|refill|cut|break|pick|dig|shake|sweep|process)\b/iu;

const EXPLICIT_CHORE_REQUEST_ZH =
  /(?:帮我|帮忙|帮一下|帮个忙|替我|麻烦你|请你|能不能(?:帮|去|把)|可以(?:帮|去|把)|你(?:能|可以|去|来|帮|替我|把|顺手|干|做|收|种|浇|清|砍)|去(?:把|干|做|浇|收|种|砍|清|弄|整理|打理|除草|砍树|种地|干活)|把[^。！？!?\n]{0,24}(?:浇|收|种|砍|清|干|做|弄|打理|整|除)|干点(?:农)?活|做点(?:农)?活|来点(?:农)?活)/u;

const BARE_IMPERATIVE_CHORE_ZH =
  /(?:开(?:出|垦|一条|一块)|清(?:理|出|掉)|翻(?:一下|一翻|出来|地)|种(?:上|下|点|进去)|浇(?:上|一遍|一下|点|水)|收(?:下来|掉|起来|割)|割(?:掉|干净)|砍(?:掉|下来)|除(?:掉|草)|砸(?:掉|碎)|挖(?:掉|出来)|喂(?:一下|食))[^。！？!?\n]{0,24}(?:出来|种上|一下|一遍|干净|上|掉|完)/u;

const EXPLICIT_CHORE_REQUEST_EN =
  /(?:(?:^|\b)(?:please|pls|kindly)\b|\b(?:could|can|would|will)\s+you\b|(?:^|\b)(?:help\s+(?:me|us)|go\s+(?:and\s+)?|let(?:'s|\s+us))\b|\bI\s+(?:need|want)\s+you\s+to\b|^(?:plant|water|harvest|till|hoe|weed|chop|clear|feed|pet|collect|load|inspect|clean|refill|cut|break|pick|dig|shake|sweep|process)\b)/iu;

const CHORE_REQUEST_WORDS_ZH =
  /(?:农活|农事|地(?:里|上)?的?(?:活|事)?|庄稼|菜地|农田|田地|作物|杂草|浇水|浇|收割|收获|收|摘|种|播种|开垦|翻地|耕地|除草|砍树|砍|砸|挖|清理|打理|整理|喂|捡|收成|草莓|防风草|萝卜|南瓜|土豆|花|干活|整地|犁地)/u;

const CHORE_REQUEST_WORDS_EN =
  /\b(?:crops?|plants?|seeds?|saplings?|soil|tiles?|fertilizer|weeds?|grass|rocks?|stones?|trees?|stumps?|logs?|debris|machines?|kegs?|casks?|animals?|pets?|troughs?|barn|coop|farm\s*work|chores?|fields?|garden|strawberr(?:y|ies)|parsnips?|cauliflowers?|potatoes?|pumpkins?|melons?|corn|wheat|flowers?|fishing|fish|crab\s*pots?|slime\s*hutch|water(?:ing)?|hoes?|hoeing|pickaxes?|axes?|scythes?|watering\s*cans?)\b/iu;

export type GuardedPlanNode = Readonly<{
  actionId?: unknown;
  nodeId?: unknown;
}>;

export type EvaluateGuardedPlanPolicyInput = Readonly<{
  stance: RelationalStance;
  intent?: string | null | undefined;
  recentPlayerText?: string | null | undefined;
  nodes: readonly GuardedPlanNode[];
  readActionChore: (actionId: string) => string | null | undefined;
}>;

export type GuardedPlanPolicyDecision =
  | Readonly<{ allowed: true }>
  | Readonly<{
      allowed: false;
      reasonCode: typeof RELATIONAL_STANCE_GUARD_REASON;
      suppressedChoreCount: number;
      choreActions: readonly string[];
    }>;

export function hasExplicitChoreRequest(recentPlayerText: string | null | undefined): boolean {
  if (typeof recentPlayerText !== "string") return false;
  const text = recentPlayerText.trim();
  if (text.length === 0) return false;
  const sentences = text
    .split(/(?<=[。！？!?\n])/u)
    .map((sentence) => sentence.trim())
    .filter(Boolean);
  return sentences.some((sentence) => {
    if (EXPLICIT_CHORE_NEGATION.test(sentence)) return false;
    if (RETROSPECTIVE_OR_RHETORICAL_CHORE_QUESTION.test(sentence)) return false;
    if (
      /[？?]\s*$/u.test(sentence) &&
      !EXPLICIT_CHORE_REQUEST_ZH.test(sentence) &&
      !EXPLICIT_CHORE_REQUEST_EN.test(sentence)
    )
      return false;
    return (
      ((EXPLICIT_CHORE_REQUEST_ZH.test(sentence) || BARE_IMPERATIVE_CHORE_ZH.test(sentence)) &&
        CHORE_REQUEST_WORDS_ZH.test(sentence)) ||
      (EXPLICIT_CHORE_REQUEST_EN.test(sentence) && CHORE_REQUEST_WORDS_EN.test(sentence))
    );
  });
}

function isGuardedStance(stance: unknown): stance is "unresolved" | "softened" {
  return stance === "unresolved" || stance === "softened";
}

export function evaluateGuardedPlanPolicy(input: EvaluateGuardedPlanPolicyInput): GuardedPlanPolicyDecision {
  const { stance, recentPlayerText, nodes, readActionChore } = input;
  if (!isGuardedStance(stance)) return Object.freeze({ allowed: true });
  if (hasExplicitChoreRequest(recentPlayerText)) return Object.freeze({ allowed: true });
  const choreActions: string[] = [];
  for (const node of Array.isArray(nodes) ? nodes : []) {
    if (node === null || typeof node !== "object") continue;
    const actionId = typeof node.actionId === "string" ? node.actionId : "";
    if (actionId.length === 0 || ALWAYS_ALLOWED_ACTION_IDS.has(actionId)) continue;
    const chore = readActionChore(actionId);
    if (typeof chore === "string" && chore.trim().length > 0) choreActions.push(actionId);
  }
  if (choreActions.length <= 1) return Object.freeze({ allowed: true });
  return Object.freeze({
    allowed: false,
    reasonCode: RELATIONAL_STANCE_GUARD_REASON,
    suppressedChoreCount: choreActions.length,
    choreActions: Object.freeze(choreActions),
  });
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export const GUARDED_CHORE_FAMILY_IDS: ReadonlySet<string> = new Set([
  "farming_crops",
  "resource_gathering",
  "machines_processing",
  "animals_pets",
]);

export const GUARDED_CHORE_TARGET_FAMILIES: ReadonlySet<string> = new Set([
  "cropTargets",
  "seedTargets",
  "soilTiles",
  "fertilizerTargets",
  "weedTargets",
  "grassTargets",
  "rockSourceTargets",
  "debrisTargets",
  "treeChopSourceTargets",
  "hoeDirtTargets",
  "machineTargets",
  "caskTargets",
  "feedTroughTargets",
  "animalProductTargets",
  "petBowlTargets",
  "slimeHutchTroughTargets",
]);

export function readActionChoreFromRegistration(registration: unknown): string | null {
  if (!isRecord(registration)) return null;
  const descriptor = isRecord(registration.descriptor) ? registration.descriptor : null;
  const targetFamily =
    descriptor !== null && typeof descriptor.targetFamily === "string" ? descriptor.targetFamily.trim() : "";
  if (targetFamily.length > 0 && GUARDED_CHORE_TARGET_FAMILIES.has(targetFamily)) return targetFamily;
  const familyId = typeof registration.familyId === "string" ? registration.familyId.trim() : "";
  if (familyId.length > 0 && GUARDED_CHORE_FAMILY_IDS.has(familyId)) return familyId;
  return null;
}

export function createGuardedPolicyChoreReader(registrations: readonly unknown[]): (actionId: string) => string | null {
  const choreByAction = new Map<string, string | null>();
  for (const registration of Array.isArray(registrations) ? registrations : []) {
    if (!isRecord(registration) || typeof registration.actionId !== "string") continue;
    choreByAction.set(registration.actionId, readActionChoreFromRegistration(registration));
  }
  return (actionId: string) => (typeof actionId === "string" ? (choreByAction.get(actionId) ?? null) : null);
}
