/**
 * The words a Game turn uses for the world, in one place.
 *
 * <p>
 * This module exists because the same fact had two spellings and a third was about to be added. The map, weather, tool,
 * season and clock tables lived inside `runtime-core.internal.ts`, while `snapshot-hud.ts` - deleted in `90b1cabf` -
 * rendered the season from a second array of its own and the clock as a bare `06:20`; a per-turn block assembled from
 * either would have had to pick a spelling per line.
 * </p>
 *
 * <p>
 * So the vocabulary MOVED here - it is not a copy. `runtime-core.internal.ts` imports these for the Chat-visible
 * `<runtime-environment>` line, `fact-brief.ts` imports them for the Game turn's world-state block, and one table is
 * what both read. Nothing here does I/O, holds state, or knows what a turn is, which is what lets the Game batch
 * composer use it without dragging the runtime's module graph into every event-pump unit test.
 * </p>
 */

import type { InFlightProgramme, InFlightProgrammeReading } from "./program-status-wait.js";
import { sanitizeUntrustedPromptText } from "./untrusted-prompt-content.js";
import type {
  FarmerDoing,
  FarmerFacing,
  NpcMarker,
  Snapshot,
  TileAreaResult,
  TileAreaRow,
} from "./extensions/stardew/bridge/protocol.js";

const SEASON_NAMES_ZH = ["春季", "夏季", "秋季", "冬季"] as const;
export const SEASON_NAMES_EN = ["Spring", "Summer", "Fall", "Winter"] as const;

/**
 * The map names a player would say out loud, against the engine's internal asset names.
 *
 * <p>
 * MEASURED 2026-10-31: the fact line published `位置: Town` and the same prompt told her to speak in the player's
 * language, never the game's internal one - so a companion who read `位置: Town` said "我们带着 (T)Hoe 去 Town". The
 * conduct had already been taught to name tools in words; the location was the one fact still arriving as an asset id.
 * </p>
 * <p>
 * Only the maps a companion can reach and would name are listed. An unlisted map keeps its engine name rather than being
 * dropped: an unnamed place is worse than an untranslated one, and `Town` in a sentence is at least true while a missing
 * `位置` would hide where she is standing.
 * </p>
 */
export const LOCATION_NAMES_ZH: Readonly<Record<string, string>> = Object.freeze({
  Farm: "农场",
  FarmHouse: "农舍",
  Town: "镇上",
  Beach: "海滩",
  Forest: "森林",
  Mountain: "山区",
  Backwoods: "山间小路",
  BusStop: "巴士站",
  Mine: "矿井",
  UndergroundMine: "矿井",
  SeedShop: "杂货铺",
  JoshHouse: "木匠铺",
  Hospital: "诊所",
  Saloon: "酒馆",
  ArchaeologyHouse: "博物馆",
  Blacksmith: "铁匠铺",
  AnimalShop: "牧场",
  FishShop: "渔具店",
  ManorHouse: "庄园",
  CommunityCenter: "社区中心",
  JojaMart: "乔家超市",
  Railroad: "铁路",
  Desert: "沙漠",
  Greenhouse: "温室",
  Cellar: "地窖",
  Barn: "畜棚",
  BigBarn: "大畜棚",
  DeluxeBarn: "高级畜棚",
  Coop: "鸡舍",
  BigCoop: "大鸡舍",
  DeluxeCoop: "高级鸡舍",
  Shed: "小屋",
  Cabins: "木屋",
  IslandWest: "西岛",
  IslandEast: "东岛",
  IslandSouth: "南岛",
  IslandNorth: "北岛",
  IslandFarmHouse: "海岛小屋",
});

/** The spoken name of a map, preferring the engine's own display name when the observation carries one. */
export function formatGameLocation(
  location: string | undefined,
  zh: boolean,
  locationDisplayName?: string | null,
): string {
  if ((location === undefined || location.length === 0) && (locationDisplayName ?? "").length === 0) return "";
  const engineName = locationDisplayName?.trim();
  const name =
    engineName !== undefined && engineName.length > 0
      ? engineName
      : location === undefined
        ? ""
        : zh
          ? (LOCATION_NAMES_ZH[location] ?? location)
          : location;
  return zh ? `位置: ${name}` : `location: ${name}`;
}

/** The season's own name, spelled once for every renderer that prints a calendar. */
export function seasonName(seasonIndex: number): string {
  return SEASON_NAMES_EN[seasonIndex] ?? "Unknown";
}

/** The map's spoken name alone, for a sentence that already says where it is speaking about. */
export function gameLocationName(
  location: string | undefined,
  zh: boolean,
  locationDisplayName?: string | null,
): string {
  const engineName = locationDisplayName?.trim();
  if (engineName !== undefined && engineName.length > 0) return engineName;
  if (location === undefined || location.length === 0) return "";
  return zh ? (LOCATION_NAMES_ZH[location] ?? location) : location;
}

const WEATHER_NAMES_ZH: Record<string, string> = {
  sunny: "晴天",
  rain: "雨天",
  // The 1.6 green-rain day: it IS raining (GameLocation.cs:1445-1452), and it is the day the farm fills with
  // weeds and debris. Naming it "雨天" hides the one fact that explains what the player will find outside.
  green_rain: "绿雨",
  snow: "下雪",
  lightning: "雷雨",
  // `isDebrisWeather` is drifting petals in spring and leaves in autumn - NOT airborne sand. "风沙" told the player
  // the wrong season: a spring afternoon was described as a dust storm.
  debris: "飘花",
  unknown: "未知天气",
};
const WEATHER_NAMES_EN: Record<string, string> = {
  sunny: "sunny",
  rain: "rainy",
  green_rain: "green rain",
  snow: "snowy",
  lightning: "thunderstorm",
  // Not "windy": the native flag is about drifting petals and leaves, and the weather itself is calm.
  debris: "petals drifting",
  unknown: "unknown weather",
};
const WEATHER_RECALL_SYNONYMS_ZH: Readonly<Record<string, readonly string[]>> = Object.freeze({
  rain: Object.freeze(["下雨", "落雨", "淋雨"]),
  green_rain: Object.freeze(["下雨", "落雨", "淋雨"]),
  lightning: Object.freeze(["下雨", "打雷"]),
  snow: Object.freeze(["下雪"]),
});

/**
 * The tools, named the way a person says them. The wire publishes a tool twice: `currentTool` /
 * `toolSlots[].label` are the native item identity (`(T)Hoe`, `(W)47` for a scythe), which is the handle a
 * plan compares against, and `toolSlots[].category` is the Mod's own tool word (`FarmhandActionCatalog.ToolEnum`),
 * which is the word the `tool:<category>` claims and `equip_tool` use. A spoken turn needs the second: measured on
 * a live session, the companion said "我们带着 (T)Hoe 去 Town" because the turn's fact line handed it the identity.
 * English keeps the category word, snake_case turned back into words; Chinese names the tool. A category the tables do
 * not have (an older Mod's `unknown`) names no tool at all - `一件工具` - rather than falling back to the identity: the
 * identity is a handle an argument copies, and a sentence that prints it is the line that taught her to say it. Nothing
 * addressable is lost, because a handle with no category is one `equip_tool` refuses anyway. See `formatHeldTool`.
 */
const TOOL_NAMES_ZH: Record<string, string> = {
  axe: "斧头",
  pickaxe: "十字镐",
  hoe: "锄头",
  watering_can: "洒水壶",
  fishing_rod: "钓竿",
  weapon: "武器",
  scythe: "镰刀",
  shears: "剪刀",
  milk_pail: "挤奶桶",
  pan: "淘金盘",
};
const TOOL_NAMES_EN: Record<string, string> = {
  axe: "axe",
  pickaxe: "pickaxe",
  hoe: "hoe",
  watering_can: "watering can",
  fishing_rod: "fishing rod",
  weapon: "weapon",
  scythe: "scythe",
  shears: "shears",
  milk_pail: "milk pail",
  pan: "pan",
};

/**
 * The native clock, localized like its sibling facts. English keeps the game's
 * own 12h reading (`6:00 PM`); Chinese carries the 24h reading plus the game
 * day's time-of-day band. The band is required, not decorative: the companion's
 * `晚霞收工与作息节律` book entry is gated on `傍晚`/`深夜`, and a 12h `6:00 PM`
 * clock fact contains neither, so without it the clock could never fire that
 * entry. 2600 (2 AM) is the last legal clock.
 */
export function formatGameClock(timeOfDay: number, zh: boolean): string {
  if (!Number.isSafeInteger(timeOfDay) || timeOfDay < 0) return "";
  const h24 = Math.floor(timeOfDay / 100);
  const minute = timeOfDay % 100;
  if (h24 > 26 || minute > 59) return "";
  // 24:00/25:00/26:00 are the late-night wrap hours (2 AM); both the displayed
  // hour and the period are decided on the RAW 24h hour, not the 12h remainder.
  const raw = h24 % 24;
  const padded = (value: number): string => String(value).padStart(2, "0");
  if (zh) return `${padded(raw)}:${padded(minute)}（${chineseTimeOfDayBand(raw)}）`;
  const period = raw < 12 ? "AM" : "PM";
  const h12 = raw % 12 === 0 ? 12 : raw % 12;
  return `${h12}:${padded(minute)} ${period}`;
}

/**
 * The game day's time-of-day bands, keyed on the native hour (0-23 after the
 * wrap). Stardew's day opens at 06:00 and its last legal clock is 02:00 (native
 * 2600), so the bands follow that day rather than a calendar day: the deep-night
 * band wraps across midnight (20:00-04:59), because 24:00-26:00 are the same
 * hours of the same night as 20:00-23:59 and not a new morning.
 */
function chineseTimeOfDayBand(rawHour: number): string {
  if (rawHour >= 5 && rawHour <= 7) return "清晨";
  if (rawHour >= 8 && rawHour <= 11) return "上午";
  if (rawHour >= 12 && rawHour <= 13) return "中午";
  if (rawHour >= 14 && rawHour <= 16) return "下午";
  if (rawHour >= 17 && rawHour <= 19) return "傍晚";
  return "深夜";
}

export function formatGameDate(day: number, seasonIndex: number, year: number, zh: boolean): string {
  // An absent reading is DROPPED, never rendered as `undefined年第undefined天` - the same rule every sibling fact here
  // follows. The wire requires all three, so this only fires for a payload that is not a full snapshot.
  if (!(Number.isSafeInteger(day) && Number.isSafeInteger(seasonIndex) && Number.isSafeInteger(year))) return "";
  const season = (zh ? SEASON_NAMES_ZH[seasonIndex] : SEASON_NAMES_EN[seasonIndex]) ?? seasonIndex;
  if (zh) return `${year}年第${day}天 ${season}`;
  return `Year ${year}, Day ${day} of ${season}`;
}

export function formatGameWeather(token: string, zh: boolean): string {
  if (typeof token !== "string" || token.length === 0) return "";
  const map = zh ? WEATHER_NAMES_ZH : WEATHER_NAMES_EN;
  const name = map[token] ?? token;
  return zh ? `天气：${name}` : `weather: ${name}`;
}

export function weatherRecallCues(weather: unknown, zh: boolean): readonly string[] {
  if (typeof weather !== "string" || weather.length === 0 || weather === "unknown") {
    return Object.freeze([]);
  }
  const primary = zh ? WEATHER_NAMES_ZH[weather] : WEATHER_NAMES_EN[weather];
  const cues: string[] = [];
  if (typeof primary === "string" && primary.length > 0) cues.push(primary);
  if (zh) {
    for (const extra of WEATHER_RECALL_SYNONYMS_ZH[weather] ?? []) {
      if (!cues.includes(extra)) cues.push(extra);
    }
  }
  return Object.freeze(cues);
}

/**
 * The actor's OWN stamina: the exact current value the native game publishes,
 * never a derived percentage, an invented maximum, or a "you are fine" default.
 * While the native persistent-fatigue flag is set the same fact carries that
 * flag, because the next morning's restore is halved by it. Absent a finite
 * reading the WHOLE fact is omitted - a silent "fine" is worse than silence.
 *
 * <p>
 * ONE DISPLAY PRECISION, STATED HERE: a tenth. The wire publishes the native `float` unchanged, so the game's own
 * tenths arrive carrying representation noise - measured 2026-11-25 (`round77`) the prompt read `体力: 254.20001`,
 * then `63.699966`, `245.90004`, `73.80031`, `65.10014`, five numbers whose last three to five digits are arithmetic
 * rather than the world. All five are tenths plus that noise, so a tenth is INFORMATION-PRESERVING: nothing the
 * engine spends is lost. It is also the whole range - `0`, `0.1`, `1` and a full `270` stay four different facts, so
 * drained, nearly drained and fresh remain distinguishable, which a whole-number reading would spend at the bottom of
 * the bar.
 * </p>
 */
export function formatGameStamina(
  stamina: number | undefined,
  exhausted: boolean | undefined,
  zh: boolean,
  maxStamina?: number | null,
): string {
  if (stamina === undefined || !Number.isFinite(stamina)) return "";
  const shown = formatWorldTenths(stamina);
  const hasMax = typeof maxStamina === "number" && Number.isFinite(maxStamina) && maxStamina > 0;
  const reading = hasMax ? `${shown}/${formatWorldTenths(maxStamina)}` : shown;
  const value = zh ? `体力: ${reading}` : `stamina: ${reading}`;
  if (exhausted !== true) return value;
  return zh ? `${value}（已疲惫）` : `${value} (exhausted)`;
}

/**
 * Rounding in TENTHS rather than dividing by 0.1: `x / 0.1 * 0.1` reintroduces the noise it was meant to remove
 * (`254.20001` -> `254.20000000000002`), while an integer count of tenths prints its shortest exact spelling.
 */
export function formatWorldTenths(value: number): string {
  const tenths = Math.round(value * STAMINA_TENTHS_PER_UNIT);
  return String(tenths / STAMINA_TENTHS_PER_UNIT);
}

/** The tenths one unit of the stamina reading is shown at: the game's own spending precision, and the noise's floor. */
const STAMINA_TENTHS_PER_UNIT = 10;
/**
 * The world context the companion sees each turn, as the one fact line Magic
 * Context injects: the native clock, date, weather and location, where she
 * stands and what she is holding, the villagers around her, the unwatered crops
 * in reach, and her own stamina. Same rule as every sibling fact - a plain
 * native read, no interpretation - and every fact whose source is absent is
 * dropped rather than defaulted.
 *
 * Two bounds keep this a line and not a second snapshot, because it is rendered
 * on every turn: the nearby names are capped and their remainder is a count, and
 * the joined line is capped in bytes. `stamina` and `tile` are required on
 * today's wire, so their optional spelling only documents the omit path a frame
 * without a readable reading takes.
 */
export type GameEnvironmentFactsSource = Pick<
  Snapshot,
  | "timeOfDay"
  | "dayOfMonth"
  | "seasonIndex"
  | "year"
  | "weather"
  | "location"
  | "locationDisplayName"
  | "tile"
  | "currentTool"
  | "currentToolSlot"
  | "toolSlots"
  | "villagerWhereabouts"
  | "npcRelationshipTargets"
  | "discoveryRadius"
  | "wateringWhereabouts"
  | "chestsSummary"
  | "chests"
  | "colorTargets"
  | "worldObjectTargets"
  | "cropTargets"
  | "cookingStationTargets"
  | "mineLevel"
  | "deepestMineLevel"
> &
  Readonly<{ stamina?: number; exhausted?: boolean; maxStamina?: number | null }>;

/** One row of the wire's `toolSlots` family: the slot that holds a tool, its native label, its tier, and its word. */
type ToolSlotRow = NonNullable<Snapshot["toolSlots"]>[number];

/**
 * The most this line may cost a turn. Four player names arrive bounded at 128
 * characters each on the wire, which three of them would spend on nothing else.
 */
export const MAX_GAME_ENVIRONMENT_FACTS_BYTES = 512;
/** A town square reaches further than three, and the rest is a count anyway. */
const MAX_NEARBY_VILLAGER_NAMES = 3;
/**
 * How many tiles apart two tiles are, Chebyshev - the distance every published family is bounded by.
 *
 * The one spelling of that arithmetic: the window test below derives from it, and the lines that ORDER rows by nearness
 * call it instead of writing the Chebyshev expression out again.
 */
export function discoveryDistance(
  actor: Readonly<{ x: number; y: number }>,
  tile: Readonly<{ x: number; y: number }>,
): number {
  return Math.max(Math.abs(tile.x - actor.x), Math.abs(tile.y - actor.y));
}

/**
 * Whether one tile lies inside the window an observation looked through, from that observation's own radius.
 *
 * THE ONE SPELLING OF THE PREDICATE. It was written twice over a number the Host owned and the Mod enforced, which is how
 * a drift survives: one copy answers "read, and empty", the other "never read". `snapshot.discoveryRadius` is the Mod's
 * own number, published with every observation, so every reader asks the producer.
 */
export function withinDiscoveryWindow(
  actor: Readonly<{ x: number; y: number }>,
  tile: Readonly<{ x: number; y: number }>,
  radius: number,
): boolean {
  return discoveryDistance(actor, tile) <= radius;
}
/**
 * The villager fact's own share of the line, so it can never crowd another fact out of it.
 *
 * This is NOT what protects her own body: `boundGameEnvironmentFacts` drops world facts before body facts, and
 * a byte share cannot order anything. What this bounds is the fact ITSELF - a crowd of walkable destinations is
 * one fact, and it must not grow until every sibling is gone. Measured: the other world facts cost 155-176 B at
 * their heaviest (deep night, green rain, a farmhouse, and the whole-map watering answer), so this share leaves
 * them room.
 */
const MAX_VILLAGER_FACT_BYTES = MAX_GAME_ENVIRONMENT_FACTS_BYTES / 2;
/** One published name's share of the line; the wire allows 128 characters. */
const MAX_ENVIRONMENT_NAME_CHARS = 16;

/**
 * The word the villager fact prints beside a name for each marker the wire publishes (`npcRelationshipTargets.marker`).
 *
 * `none` prints NOTHING rather than a word, because "no marker" is the ordinary case and a line that said `皮埃尔[无]`
 * would spend its bytes stating the absence of a fact. The other three are the engine's own three states, each named for
 * what it is: a quest in her log that wants this villager, a live special order they requested, or something the engine
 * has queued to say.
 *
 * The table is a TOTAL record over the wire's own union, so a fourth marker cannot reach this line unnamed.
 */
export const NPC_MARKER_WORDS: Readonly<Record<NpcMarker, string>> = Object.freeze({
  quest: "委托",
  special_order: "订单",
  dialogue: "有话",
  none: "",
});

/**
 * The one colour word table a chest's paint is named by. Keys are the Mod's own `r,g,b` spelling of the engine's
 * `DiscreteColorPicker.getColorFromSelection` palette; the value is the word printed beside the chest.
 */
export const CHEST_COLOR_NAMES: ReadonlyMap<string, string> = new Map([
  ["85,85,255", "深蓝"],
  ["119,191,255", "蓝色"],
  ["0,170,170", "青色"],
  ["0,234,175", "青绿"],
  ["0,170,0", "绿色"],
  ["159,236,0", "黄绿"],
  ["255,234,18", "黄色"],
  ["255,167,18", "橙色"],
  ["255,105,18", "橙红"],
  ["255,0,0", "红色"],
  ["135,0,35", "酒红"],
  ["255,173,199", "粉色"],
  ["255,117,195", "玫红"],
  ["172,0,198", "紫色"],
  ["143,0,255", "紫罗兰"],
  ["89,11,142", "深紫"],
  ["64,64,64", "深灰"],
  ["100,100,100", "灰色"],
  ["200,200,200", "浅灰"],
  ["254,254,254", "白色"],
]);

/** The printed colour word for a chest's `color`, or `undefined` when the chest carries no paint. */
export function chestColorWord(color: unknown): string | undefined {
  return typeof color === "string" ? CHEST_COLOR_NAMES.get(color.trim()) : undefined;
}

/** The single naming helper shared by the chest row and `sceneCuesOf`. */
export function chestDisplayName(row: Readonly<{ displayName?: unknown; color?: unknown }>): string | undefined {
  const base = typeof row.displayName === "string" ? row.displayName.trim() : "";
  if (base.length === 0) return undefined;
  const word = chestColorWord(row.color);
  return word === undefined ? base : `${word}${base}`;
}

export const MAX_SIGN_TEXT_CHARS = 24;

/**
 * One TextSign's visible text after the Host's single cleaning pass: control characters and line breaks collapse to one
 * space, tag delimiters become full-width so a sign cannot forge a block, and the result is bounded like a placed name.
 */
export function signTextLabel(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const cleaned = sanitizeUntrustedPromptText(value, MAX_SIGN_TEXT_CHARS);
  return cleaned === "" ? undefined : cleaned;
}

function boundedName(value: string): string {
  const characters = Array.from(value);
  return characters.length <= MAX_ENVIRONMENT_NAME_CHARS
    ? value
    : `${characters.slice(0, MAX_ENVIRONMENT_NAME_CHARS - 1).join("")}…`;
}

/** The tile under her feet, in the map's own coordinates. */
function formatGameTile(tile: { readonly x: number; readonly y: number } | undefined, zh: boolean): string {
  if (!(Number.isFinite(tile?.x) && Number.isFinite(tile?.y))) return "";
  return `${zh ? "脚下" : "tile"}: (${String(tile?.x)}, ${String(tile?.y)})`;
}

/**
 * The `toolSlots` row the held-tool fact states, or undefined when the wire's own pair does not agree.
 *
 * ONE RESOLUTION, TWO READERS. `formatHeldTool` reads that row's name and level through this, and
 * `formatOtherToolLevels` leaves exactly this row out - so the level of the tool in her hand is stated once, by the
 * fact that owns it, and every other tool's level is stated by the fact that owns THAT. The wire publishes the level
 * beside the slot that holds the tool (`BridgeToolSlot.upgradeLevel`), so the two fields are matched here rather than
 * assumed: an unmatched slot costs the level and never the name.
 */
function heldToolSlot(source: GameEnvironmentFactsSource): ToolSlotRow | undefined {
  const tool = source.currentTool;
  if (typeof tool !== "string" || tool.length === 0) return undefined;
  const slot = source.currentToolSlot;
  if (typeof slot !== "number" || !Number.isSafeInteger(slot)) return undefined;
  const occupant = (source.toolSlots ?? []).find((candidate) => candidate.slot === slot);
  return occupant?.label === tool ? occupant : undefined;
}

/**
 * A tool's upgrade as the line prints it: a marker for an upgrade, nothing for the basic tier, and a word for a tool
 * that cannot be upgraded at all.
 *
 * THE THREE CASES ARE THREE FACTS. `upgradeLevel` is ABSENT for a tool the engine will not upgrade (`new MilkPail()`
 * `.UpgradeLevel == -1`) and 0 for a tool at its basic tier, and the engine's own `Tool.tilesAffected` reads the
 * difference. A basic tool carries no marker - every tool a new farmer holds is basic, so a `+0` on each of them would
 * be three tokens saying nothing - while a tool that cannot upgrade says so, because silence there reads as "basic".
 */
function toolLevelMarker(upgradeLevel: number | undefined, zh: boolean, reaching = false): string {
  if (!Number.isSafeInteger(upgradeLevel)) return zh ? "（不可升级）" : " (does not upgrade)";
  const level = upgradeLevel as number;
  const marker = level > 0 ? (zh ? `（+${String(level)}）` : ` (+${String(level)})`) : "";
  // REACHING IS A FOURTH FACT, and it is the one that changes what a charge means: the engine raises toolPower while
  // `upgradeLevel + (Reaching ? 1 : 0) > toolPower`, so an enchanted basic hoe reaches charge 1. Said in words rather than
  // as another number, because the reader's map from a charge to the tiles it touches is the ladder, not the tier.
  return reaching ? marker + (zh ? "（附魔·触及）" : " (Reaching: one charge further)") : marker;
}

const TOOL_QUALIFIED_SUFFIXES: readonly (readonly [string, keyof typeof TOOL_NAMES_ZH])[] = Object.freeze([
  ["WateringCan", "watering_can"],
  ["Pickaxe", "pickaxe"],
  ["MilkPail", "milk_pail"],
  ["Scythe", "scythe"],
  ["Shears", "shears"],
  ["Axe", "axe"],
  ["Hoe", "hoe"],
  ["Rod", "fishing_rod"],
  ["Pan", "pan"],
]);

/** Derives the family noun cue (e.g. `(T)CopperAxe` -> `斧头`) from the authoritative tool vocabulary. */
export function toolRecallCuesFromQualifiedId(qualifiedItemId: unknown, zh: boolean): readonly string[] {
  if (typeof qualifiedItemId !== "string" || qualifiedItemId.length === 0) return Object.freeze([]);
  const map = zh ? TOOL_NAMES_ZH : TOOL_NAMES_EN;
  if (qualifiedItemId.startsWith("(T)")) {
    const rawName = qualifiedItemId.slice(3);
    for (const [suffix, category] of TOOL_QUALIFIED_SUFFIXES) {
      if (rawName.endsWith(suffix)) {
        const label = map[category];
        return label !== undefined ? Object.freeze([label]) : Object.freeze([]);
      }
    }
  }
  return Object.freeze([]);
}

/** The tool's own word, from the one table that names tools - never the native identity an argument copies. */
function toolName(category: string | undefined, zh: boolean): string {
  return (
    (category === undefined ? undefined : (zh ? TOOL_NAMES_ZH : TOOL_NAMES_EN)[category]) ??
    (zh ? "一件工具" : "a tool")
  );
}

/**
 * The tool in her hand, named the way the wire's own sibling names it.
 *
 * `currentTool` is the native item identity (`(T)Hoe`), which is the handle a plan compares against and which a
 * spoken turn must never repeat; the same slot's `category` is the Mod's tool word, so the fact reads "hoe" /
 * "锄头". The identity prints NOWHERE, not even as a fallback. The upgrade level comes from the same slot row, through
 * `heldToolSlot` - the resolution `formatOtherToolLevels` also uses to leave this row out.
 */
function formatHeldTool(source: GameEnvironmentFactsSource, zh: boolean): string {
  const tool = source.currentTool;
  if (typeof tool !== "string" || tool.length === 0) return "";
  const occupant = heldToolSlot(source);
  return `${zh ? "手持" : "holding"}: ${toolName(occupant?.category, zh)}${toolLevelMarker(occupant?.upgradeLevel, zh, occupant?.reaching === true)}`;
}

/** How many carried tools the bag fact names before it counts the rest. */
const MAX_OTHER_TOOL_ROWS = 6;

/**
 * Every OTHER tool she carries, with its own upgrade level - the half `formatHeldTool` cannot answer.
 *
 * <p>
 * WHY THIS EXISTS. `toolSlots[].upgradeLevel` is what the Mod's tool handlers validate a `charge` against
 * (`CurrentTool.upgradeLevel + (Reaching ? 1 : 0)`, then the engine's `Tool.tilesAffected`), and the wire publishes
 * it for every slot; exactly one renderer read it, for the row the held slot names. So a watering can one slot over
 * from her hand had a tier her whole watering plan depends on and no line in the delivery said it - the rest were
 * "labels, not places" in `TARGET_FAMILY_LABELS`, which is true about places and was being read as the whole
 * disposition of the family.
 * </p>
 * <p>
 * THE HELD TOOL IS NOT SAID TWICE: this fact leaves out exactly the row `formatHeldTool` states (the same split
 * `formatHeldSeeds` makes with `formatCarrying`), and a bag whose only tool is the one in her hand prints no fact at
 * all. The bound names what it left out, because a bag can hold 36 tools and a list that silently stopped at six
 * would read as the whole bag.
 * </p>
 */
function formatOtherToolLevels(source: GameEnvironmentFactsSource, zh: boolean): string {
  const held = heldToolSlot(source);
  const others = (source.toolSlots ?? []).filter(
    (row) => row !== held && typeof row.label === "string" && row.label !== "",
  );
  if (others.length === 0) return "";
  const named = others
    .slice(0, MAX_OTHER_TOOL_ROWS)
    .map((row) => `${toolName(row.category, zh)}${toolLevelMarker(row.upgradeLevel, zh)}`);
  const rest = others.length - named.length;
  const tail = rest > 0 ? (zh ? `（另 ${String(rest)} 把未列出）` : ` (+${String(rest)} more)`) : "";
  return `${zh ? "其余工具" : "other tools"}: ${named.join(zh ? "、" : ", ")}${tail}`;
}

/**
 * The villagers standing with her, and the ones she could walk to.
 *
 * `villagerWhereabouts` describes every loaded location, so this reads only the map she is on and splits it at
 * the Mod's own discovery envelope. Inside it, `npcRelationshipTargets` already publishes an address for every
 * villager, so a name is the whole fact. Beyond it that family is empty BY CONSTRUCTION (`TargetDiscoveryRadius`,
 * 6), and a name alone would be a rumour about someone she cannot see.
 *
 * A villager standing on her map past the envelope is a DESTINATION, not a statistic: she can walk there, and
 * the radius-6 family lights up when she arrives. So the far ones are published as `name(x,y)`, nearest first,
 * and the count that remains is what the cap hid rather than what the map holds. Measured 2026-10-31
 * (`round17`): a Town observation carried `npcRelationshipTargets: []` while `villagerWhereabouts` listed
 * Shane in Town, this line said "本图另有 12 人" and named nobody, and the companion spent two trips to Town
 * and called `talk_to_npc` zero times.
 *
 * Both halves are bounded, because this is rendered on every turn: the near names are capped at three, the
 * destinations by the fact's own byte share, and the remainder is always a count - "is anyone here" must stay
 * answerable in both directions.
 */
function formatNearbyVillagers(source: GameEnvironmentFactsSource, zh: boolean): string {
  const tile = source.tile;
  if (tile === undefined || !Number.isFinite(tile.x) || !Number.isFinite(tile.y)) return "";
  const here = (source.villagerWhereabouts ?? []).filter((villager) => villager.inCurrentLocation === true);
  if (here.length === 0) return "";
  const distance = (villager: { readonly x: number; readonly y: number }): number => discoveryDistance(tile, villager);
  const ordered = here.sort((left, right) => distance(left) - distance(right));
  // The marker lives on the radius-bounded family, and the three names this line prints are all inside the window this
  // observation published (`source.discoveryRadius`, the Mod's own envelope). Joined by name, so the two families
  // cannot disagree about who carries a marker - they publish the same string under `npcName`.
  const markers = new Map((source.npcRelationshipTargets ?? []).map((row) => [row.npcName, row.marker] as const));
  const name = (villager: { readonly npcName: string; readonly displayName: string }): string =>
    `${boundedName(zh ? villager.displayName : villager.npcName)}${markerSuffix(markers.get(villager.npcName), zh)}`;
  const named = ordered
    .filter((villager) => withinDiscoveryWindow(tile, villager, source.discoveryRadius))
    .slice(0, MAX_NEARBY_VILLAGER_NAMES)
    .map(name);
  // An unreadable tile cannot be a destination: `NaN` in a coordinate is not an address, so such a row stays
  // inside the count rather than being published as somewhere to walk.
  const reachable = ordered.filter(
    (villager) =>
      !withinDiscoveryWindow(tile, villager, source.discoveryRadius) &&
      Number.isFinite(villager.x) &&
      Number.isFinite(villager.y),
  );
  const destinations: string[] = [];
  const compose = (): string => {
    const segments: string[] = [];
    if (named.length > 0) segments.push(`${zh ? "附近" : "nearby"}: ${named.join(zh ? "、" : ", ")}`);
    if (destinations.length > 0)
      segments.push(`${zh ? "本图可去" : "on this map"}: ${destinations.join(zh ? "、" : ", ")}`);
    const hidden = here.length - named.length - destinations.length;
    if (hidden > 0) segments.push(zh ? `另有 ${hidden} 人` : `${hidden} more`);
    return segments.join(zh ? "；" : "; ");
  };
  for (const villager of reachable) {
    destinations.push(`${name(villager)}(${villager.x},${villager.y})`);
    // The remainder is part of the same fact, so the share has to hold the fact WITH its count.
    if (Buffer.byteLength(compose(), "utf8") > MAX_VILLAGER_FACT_BYTES) {
      destinations.pop();
      break;
    }
  }
  return compose();
}

/**
 * The bubble over a villager's head, as the word the wire's own marker names it.
 *
 * Measured `round92`: the player asked "there is a question mark over Pierre - what quest is that? does she know?", and
 * she did not - the snapshot carried `talkedToToday`, `specialOrderTargets` and `activeSpecialOrderKeys` and no field
 * about the villager in front of her. This is where that field reaches her, beside the name it belongs to.
 */
function markerSuffix(marker: string | undefined, zh: boolean): string {
  if (marker === undefined || marker === "none") return "";
  const word = NPC_MARKER_WORDS[marker as keyof typeof NPC_MARKER_WORDS];
  return word === undefined || word.length === 0 ? "" : zh ? `[${word}]` : `[${marker}]`;
}

/**
 * The chests in the location she is standing in: how many, what they hold, how many are full.
 *
 * THE LOCATION'S ANSWER, not the radius-bounded one. `chests` is the entity family and `DiscoverChestStates` bounds it to
 * the Mod's six-tile discovery radius, so counting that list would print `箱子: 0` while standing next to a chest and
 * `chestsSummary` counts a container across the farm - the same false-zero shape `待浇水作物: 0` was (measured
 * 2026-10-31), and the reason this summary exists at all.
 *
 * The line says WHICH LOCATION it counted. A location-wide number is still not a world total, and the `本图`/`this
 * location` qualifier is what keeps a reader from hearing "the farm has 3 chests" from a count taken in the farmhouse.
 *
 * An ABSENT summary means the Mod did not measure it (the container actions were not advertised) and stays silent; a
 * measured zero is the answer to "do I have any chests here" and is printed, so "none here" and "the field never
 * arrived" stay distinguishable.
 *
 * ONE PREDICATE, SO THIS LINE HAS NOTHING TO EXPLAIN. It used to do more than print: when the count came out smaller
 * than the chest rows the same observation carried, it appended `这次观察还列出 3 个箱子 (2,10)…，本图的计数没算它们` - a
 * sentence reporting an argument between two predicates as if the world had said both halves. Measured 2026-11-18
 * (`round76`): the FarmHouse printed 「本图箱子: 0（物品 0）」 beside three chests it listed itself. The Mod now answers
 * "is this a chest" once, through `TryDescribePlacedChest`, for the summary and the row families alike, so the count
 * cannot be smaller than the rows beside it and a wrapper that narrated the difference would be the lie it describes.
 */
function formatChestsSummary(source: GameEnvironmentFactsSource, zh: boolean): string {
  const summary = source.chestsSummary;
  if (summary === undefined) return "";
  // The full count is only worth the bytes when it is non-zero: "0 full" spends the line saying nothing the item count
  // did not already say.
  const full = summary.fullCount > 0 ? summary.fullCount : undefined;
  return zh
    ? full === undefined
      ? `${CHEST_COUNT_FIELD_ZH}: ${summary.chestCount}（物品 ${summary.itemCount}）`
      : `${CHEST_COUNT_FIELD_ZH}: ${summary.chestCount}（物品 ${summary.itemCount}；已满 ${full}）`
    : full === undefined
      ? `chests here: ${summary.chestCount} (items ${summary.itemCount})`
      : `chests here: ${summary.chestCount} (items ${summary.itemCount}; full ${full})`;
}

/**
 * The one spelling of the chest-count field's label, so the line the model reads and the gate that reads the line are
 * the same name: a gate whose literal drifted from the rendered word would scan a block for a field that is no longer
 * in it and report agreement with itself.
 */
export const CHEST_COUNT_FIELD_ZH = "本图箱子";

/**
 * The chests THIS observation named, as tiles: the population the agreement gate holds the count line to.
 *
 * <p>
 * Three families publish a placed chest - `chests` (the radius-bounded container family), `colorTargets` (the repaint
 * action addresses chests by definition) and `worldObjectTargets` (the furniture family, where a house's chests arrive
 * beside its bed). A chest can be in more than one of them, which is why the tiles are deduplicated rather than added:
 * the question is "how many chests did this observation name", not "how many rows".
 * </p>
 * <p>
 * `buildingChestTargets` is deliberately NOT here. Those rows are a building's OWN internal chest (a Mill's input),
 * which never enters the location's object layer and so is not one of the location's containers - counting it here
 * would manufacture the very disagreement this reads for.
 * </p>
 */
export function observationChestTiles(
  source: Partial<Pick<Snapshot, "location" | "chests" | "colorTargets" | "worldObjectTargets">>,
): readonly Readonly<{ x: number; y: number }>[] {
  const here = source.location;
  const tiles = new Map<string, Readonly<{ x: number; y: number }>>();
  const add = (row: Readonly<{ x: number; y: number; location?: string }>): void => {
    if (!(Number.isFinite(row.x) && Number.isFinite(row.y))) return;
    if (row.location !== undefined && row.location !== here) return;
    tiles.set(`${row.x},${row.y}`, Object.freeze({ x: row.x, y: row.y }));
  };
  // `chests` rows describe `snapshot.location` by construction and carry no `location` of their own.
  for (const row of source.chests ?? []) add(row);
  for (const row of source.colorTargets ?? []) add(row);
  for (const row of source.worldObjectTargets ?? []) if (row.isChest === true) add(row);
  return Object.freeze([...tiles.values()]);
}

/**
 * How many crops need water, and where the nearest one is.
 *
 * THE WHOLE-MAP ANSWER, not the radius-bounded one. This used to count `cropTargets`, which `DiscoverCropTargets` bounds
 * to `TargetDiscoveryRadius` (6) so an out-of-reach target is not offered as an action - correct for a target list and
 * wrong for a count. A farm with 24 dry tiles beyond that radius rendered `待浇水作物: 0`: the prompt stated a total it had
 * never measured. Measured 2026-10-31.
 *
 * `wateringWhereabouts` is published for exactly this reason, beside `harvestWhereabouts` which solved the same problem
 * for harvest. The nearest tile is named so the answer is actionable rather than only true.
 */
function formatUnwateredCrops(source: GameEnvironmentFactsSource, zh: boolean): string {
  const whereabouts = source.wateringWhereabouts;
  if (whereabouts !== undefined) {
    const here = whereabouts.find((entry) => entry.location === source.location);
    if (here !== undefined && here.needsWaterCount > 0)
      return here.nearestX === undefined || here.nearestY === undefined
        ? zh
          ? `待浇水作物: ${here.needsWaterCount}`
          : `unwatered crops: ${here.needsWaterCount}`
        : zh
          ? `待浇水作物: ${here.needsWaterCount}（最近: ${here.nearestX},${here.nearestY}）`
          : `unwatered crops: ${here.needsWaterCount} (nearest: ${here.nearestX},${here.nearestY})`;
    if (whereabouts.length > 0) {
      const elsewhere = whereabouts.map((entry) => `${entry.location}:${entry.needsWaterCount}`).join(", ");
      return zh ? `本图待浇水作物: 0（其他地图: ${elsewhere}）` : `unwatered crops here: 0 (elsewhere: ${elsewhere})`;
    }
    return zh ? "待浇水作物: 0" : "unwatered crops: 0";
  }
  // No whole-map answer: say what was actually observed rather than presenting a bounded count as a total.
  const crops = source.cropTargets;
  if (crops === undefined) return "";
  return zh
    ? `附近待浇水作物: ${crops.length}（仅 6 格内）`
    : `nearby unwatered crops: ${crops.length} (within 6 tiles only)`;
}

/**
 * How many crops are ready to pick, and where the nearest one is.
 *
 * THE SAME QUADRANT, ONE CROP LATER. `harvestWhereabouts` was already published and already validated, and nothing
 * rendered it - so the only way to learn that anything was ripe was a full `stardew_observe`, and a companion who had
 * just finished watering had no per-turn signal that the crop it walked past was ready.
 *
 * It lived in `snapshot-hud.ts`, a per-turn block whose only reader was a `typeof` guard, so the fact reached nobody for
 * as long as that block existed. The block is gone; the fact is here, in the paragraph the companion actually reads.
 *
 * The whole-map count is the Mod's own scan, and the nearest tile is named so the answer is actionable rather than only
 * true - the same shape as `formatUnwateredCrops` beside it.
 */
export function formatRipeCrops(
  source: Pick<GameEnvironmentFactsSource, "location"> & Partial<Pick<Snapshot, "harvestWhereabouts">>,
  zh: boolean,
): string {
  const whereabouts = source.harvestWhereabouts;
  if (whereabouts === undefined) return "";
  const here = whereabouts.find((entry) => entry.location === source.location);
  if (here !== undefined && here.readyForHarvestCount > 0)
    return here.nearestX === undefined || here.nearestY === undefined
      ? zh
        ? `可收作物: ${here.readyForHarvestCount}`
        : `ripe crops: ${here.readyForHarvestCount}`
      : zh
        ? `可收作物: ${here.readyForHarvestCount}（最近: ${here.nearestX},${here.nearestY}）`
        : `ripe crops: ${here.readyForHarvestCount} (nearest: ${here.nearestX},${here.nearestY})`;
  if (whereabouts.length === 0) return zh ? "可收作物: 无" : "ripe crops: none";
  const elsewhere = whereabouts.map((entry) => `${entry.location}:${entry.readyForHarvestCount}`).join(", ");
  return zh ? `本图可收作物: 0（其他地图: ${elsewhere}）` : `ripe crops here: 0 (elsewhere: ${elsewhere})`;
}

/**
 * What a held body asks of the next turn, in the answers the wire's own facts can support.
 *
 * `await_settlement` is an execution of ours holding the actor (the modal it opened is closing it), `retry_now` is a
 * hold the Mod itself promises to release inside its own retry window, `next_turn` is a hold nothing short of the engine
 * ending it can lift (a cutscene, a day transition, a faint), and `unknown` is the honest answer when the snapshot
 * publishes no holder.
 */
export type BodyWayForward = "await_settlement" | "retry_now" | "clear_modal" | "next_turn" | "unknown";

/** One hold as the line renders it: what the wire names, whether a command can take the body, and what to do next. */
type BodyHold = Readonly<{ takeover: boolean | undefined; next: BodyWayForward }>;

export const DISMISSIBLE_MODAL_TYPES: ReadonlySet<string> = new Set([
  "DialogueBox",
  "ItemListMenu",
  "ItemGrabMenu",
  "GameMenu",
  "MineElevatorMenu",
  "CraftingPage",
  "ForgeMenu",
  "MuseumMenu",
  "TailoringMenu",
  "ShippingMenu",
]);

export const ACTION_CLEARABLE_MODAL_TYPES: ReadonlySet<string> = new Set([
  "LevelUpMenu",
  "ShopMenu",
  ...DISMISSIBLE_MODAL_TYPES,
]);

/**
 * The way out of each hold, keyed on the wire's closed `actorDispositionKind` set (`WorldModel.KindForWire`).
 *
 * THE SAME DECISION TABLE AS THE MOD'S OWN ADMISSION, stated where the model reads it. `WorldModel.HoldReasonCode` and
 * `ExecutionAdmission` already answer "may this command run" from these five kinds, and until now the per-turn line
 * answered it with `身体: 忙（modal）` - the holder and nothing else. Measured 2026-11-13 (`round47`, her own account):
 * "entering the farmhouse the state became 身体: 忙（不可行动）, I read 'body busy' as 'nothing may be submitted this
 * turn', and so I stopped submitting anything. That was my mistake: body busy means the engine is holding the actor;
 * what I should have done is look at the state, wait for the settlement, and see when it releases - not give up by
 * default." A label that names no way out reads as a prohibition, and she read it as one.
 *
 * `modal` is the only kind split by another field: `actorDispositionActionOwned` is the Mod's own statement that the
 * mounted modal belongs to an execution we started (it is closing it, so the release is that execution's settlement),
 * and a modal nobody owns has to be answered or closed by the world before the body is free again.
 */
const BODY_HOLDS: Readonly<Record<string, BodyHold>> = Object.freeze({
  modal: Object.freeze({ takeover: false, next: "next_turn" }),
  event: Object.freeze({ takeover: false, next: "next_turn" }),
  pass_out: Object.freeze({ takeover: false, next: "next_turn" }),
  transient: Object.freeze({ takeover: true, next: "retry_now" }),
});

/** The modal an execution of ours opened: it is being closed by that execution, so waiting is the way forward. */
const MODAL_OWNED_BY_ACTION: BodyHold = Object.freeze({ takeover: false, next: "await_settlement" });

/** An unowned modal with a dedicated modal-clearing command (`respond_level_up`, `answer_dialogue`, `dismiss_modal`, `shop_purchase`). */
const MODAL_CLEARABLE_BY_ACTION: BodyHold = Object.freeze({ takeover: true, next: "clear_modal" });

/** The hold nothing names: the snapshot says the body is not actionable and does not say what holds it. */
const BODY_HOLD_UNKNOWN: BodyHold = Object.freeze({ takeover: undefined, next: "unknown" });

export const BODY_WAY_FORWARD_ZH: Readonly<Record<BodyWayForward, string>> = Object.freeze({
  await_settlement: "等结算",
  retry_now: "重试可行",
  clear_modal: "响应弹窗可解除",
  next_turn: "下一回合",
  unknown: "未知",
});

export const BODY_WAY_FORWARD_EN: Readonly<Record<BodyWayForward, string>> = Object.freeze({
  await_settlement: "await settlement",
  retry_now: "retry is possible",
  clear_modal: "modal action clears it",
  next_turn: "later turn",
  unknown: "unknown",
});

/**
 * The body as one line: what holds it, whether a command can take it, and what to do next.
 *
 * Deliberately not `activeExecution`: that key is withheld from the always-on block by name ("the Host already owns
 * execution state from action receipts"), and an action id here would read as an instruction to repeat the previous
 * turn rather than as a description of the body. `actionable` plus the disposition answer the question from facts that
 * are already projected every turn.
 *
 * ABSENT MEANS THE MOD DID NOT PROJECT THE BODY: with no `actionable` and no disposition the line says nothing, rather
 * than claiming "free". A read that is PRESENT but unexplained says `未知` for the half it cannot answer - a body whose
 * `actionable` is false while no disposition names the holder prints `持有: 未知 · 下一步: 未知`, because "cannot act"
 * without a holder or a way out is the reading that made her stop submitting. The wire's five kinds are the population;
 * a kind this table has not met renders its own name and `未知` rather than a guessed hold, so a Mod that adds one is
 * visible in the line instead of silently mistranslated.
 */
function resolveBodyHold(
  named: string,
  source: Partial<Pick<Snapshot, "actorDispositionDetail" | "actorDispositionActionOwned">>,
): BodyHold | undefined {
  if (named === "event") {
    return typeof source.actorDispositionDetail === "string" &&
      ACTION_CLEARABLE_MODAL_TYPES.has(source.actorDispositionDetail)
      ? MODAL_CLEARABLE_BY_ACTION
      : BODY_HOLDS.event;
  }
  if (named !== "modal") return BODY_HOLDS[named];
  if (source.actorDispositionActionOwned === true) return MODAL_OWNED_BY_ACTION;
  if (
    typeof source.actorDispositionDetail === "string" &&
    ACTION_CLEARABLE_MODAL_TYPES.has(source.actorDispositionDetail)
  ) {
    return MODAL_CLEARABLE_BY_ACTION;
  }
  return BODY_HOLDS.modal;
}

function formatUnlockedRecipes(recipes: Snapshot["pendingLevelUpRecipes"], zh: boolean): string {
  if (!Array.isArray(recipes) || recipes.length === 0) return "";
  const formatted = recipes.map((recipe) => {
    const desc = recipe.description ? (zh ? `：${recipe.description}` : `: ${recipe.description}`) : "";
    return `${recipe.displayName} [${recipe.targetId}]${desc}`;
  });
  return zh ? `新学会配方: ${formatted.join("、")}` : `unlocked recipes: ${formatted.join("; ")}`;
}

function modalHoldNote(
  named: string,
  detail: string | null | undefined,
  hold: BodyHold | undefined,
  pendingLevelUps: readonly string[] | undefined,
  pendingLevelUpRecipes: Snapshot["pendingLevelUpRecipes"],
  zh: boolean,
): string {
  if (hold === undefined || named !== "modal") return "";
  if (detail === "ReadyCheckDialog") {
    return zh
      ? "（多人睡觉确认：正等对方农夫确认，不要调 answer_dialogue / dismiss_modal，也别停掉睡眠程序）"
      : " (multiplayer sleep confirmation: waiting for the other farmer; do not call answer_dialogue / dismiss_modal or cancel your sleep program)";
  }
  if (detail === "LevelUpMenu") {
    const parts: string[] = [];
    if (Array.isArray(pendingLevelUps) && pendingLevelUps.length > 0) {
      parts.push(zh ? `待确认升级: ${pendingLevelUps.join(", ")}` : `pending level-ups: ${pendingLevelUps.join(", ")}`);
    }
    const unlocks = formatUnlockedRecipes(pendingLevelUpRecipes, zh);
    if (unlocks !== "") parts.push(unlocks);
    if (parts.length > 0) return zh ? `（${parts.join("；")}）` : ` (${parts.join("; ")})`;
  }
  return "";
}

/** The wire's `actorDispositionKind` for a body held by an engine scene (`WorldModel.KindForWire`). */
const SCENE_HOLD_KIND = "event";

/** Whether the snapshot's body disposition is an engine-held scene. */
export function isSceneHoldDisposition(world: Pick<Snapshot, "actorDispositionKind">): boolean {
  return world.actorDispositionKind === SCENE_HOLD_KIND;
}

export function isBodyBusyForRecall(
  source: Partial<Pick<Snapshot, "actionable" | "actorDispositionKind" | "activeExecution">> | undefined,
  inFlight?: InFlightProgrammeReading,
): boolean {
  if (inFlight !== undefined && inFlight.programmes.some((p) => p.remaining > 0)) return true;
  if (source === undefined) return false;
  if (source.activeExecution !== undefined && source.activeExecution !== null) return true;
  if (source.actorDispositionKind !== undefined && source.actorDispositionKind !== "idle") return true;
  return source.actionable === false;
}

export function formatBodyState(
  source: Partial<
    Pick<
      Snapshot,
      | "actionable"
      | "actorDispositionKind"
      | "actorDispositionDetail"
      | "actorDispositionActionOwned"
      | "activeExecution"
      | "pendingLevelUps"
      | "pendingLevelUpRecipes"
    >
  >,
  zh: boolean,
  inFlight?: InFlightProgrammeReading,
): string {
  const disposition = source.actorDispositionKind;
  const named = disposition !== undefined && disposition !== "idle" ? disposition : undefined;
  const execution = source.activeExecution ?? null;
  if (named === undefined) {
    if (execution !== null) return bodyExecutingLine(execution, zh, inFlight);
    const ledgerLine = bodyLedgerOnlyLine(inFlight, zh);
    if (ledgerLine !== "") return ledgerLine;
    if (source.actionable === undefined) return "";
    if (source.actionable) return zh ? "身体: 空闲" : "body: free";
    // THREE `未知` IN A ROW IS A FIELD READ THAT DOES NOT SAY WHY IT COULD NOT BE READ. The snapshot states that the
    // body cannot act and names no holder, which is a different fact from "the holder is unknown" - so the holder half
    // says that the frame did not name who is holding her. The takeover half then follows from it: a body nobody was
    // named for is not one a command can be said to take over.
    //
    // AND THE WIRE'S OWN WORD STAYS OUT OF THE SENTENCE: this line used to print `actorDispositionKind` to the model, which
    // is a field name from the protocol, not something a companion can act on or a player would say.
    return bodyHoldLine(
      BODY_HOLD_UNKNOWN,
      zh ? "未知（这一帧没说谁占着她）" : "unknown (this frame did not say who is holding her)",
      zh,
    );
  }
  const hold = resolveBodyHold(named, source);
  const detail = source.actorDispositionDetail;
  const holder = typeof detail === "string" && detail.length > 0 ? `${named}/${detail}` : named;
  // A KIND THIS TABLE HAS NOT MET: the kind is named, and the half that cannot answer says so.
  const holdNote = modalHoldNote(named, detail, hold, source.pendingLevelUps, source.pendingLevelUpRecipes, zh);
  const why =
    hold === undefined
      ? zh
        ? `（这张表还没有 ${named} 这个持有者的出口）`
        : ` (this table has no way out for ${named})`
      : undefined;
  return bodyHoldLine(hold ?? BODY_HOLD_UNKNOWN, holder, zh, why, holdNote);
}

/**
 * Her own execution, in the words the rest of the line uses: what it is doing, whether a command can take the body,
 * and what releases it.
 *
 * The action and the state are the Mod's own (`activeExecution.action`/`.state`), the phase is its `approaching`/
 * `committed` distinction where it names one, and `interruptible` is the Mod's answer to the takeover question - never
 * a guess from the action id, which is why an absent flag prints `未知` with its reason rather than `否`.
 */
function formatProgramBadge(program: InFlightProgramme, position: number): string {
  const ageSec = program.elapsedMs !== undefined ? Math.max(0, Math.round(program.elapsedMs / 1000)) : undefined;
  const prioTag = program.priority === "foreground" ? "·fg" : program.priority === "background" ? "·bg" : "";
  // A POSITION, NOT THE PROGRAM'S OWN HANDLE. This printed `program.programId` (`plan_31_4dba51ca84e90872`) into the line she
  // reads every turn, and `gates/product/check-agent-input-hygiene.mjs --run` named it ten times on
  // `multiplayer-loop-e5a70509`'s own session. Nothing she can call takes that id - the takeover question is a boolean, and the
  // id appears in no tool's arguments - so it was a machine token with no next step attached, wrapped around the two facts that
  // DO answer something: her own description of the work and how many steps are left.
  const label = `程序#${String(position)}`;
  const header = ageSec === undefined ? `${label}${prioTag}` : `${label}·${ageSec}s${prioTag}`;
  const intent = typeof program.intent === "string" && program.intent.length > 0 ? ` "${program.intent}"` : "";
  const trunk = typeof program.trunkSummary === "string" && program.trunkSummary.length > 0 ? program.trunkSummary : "";
  const head = `[${header}]${intent}`;
  return trunk.length > 0 ? `${head} ${trunk}` : head;
}

function formatConcurrentProgramsClause(others: readonly InFlightProgramme[], omitted: number, zh: boolean): string {
  const totalOther = others.length + omitted;
  if (totalOther <= 0) return "";
  const shown = others
    .slice(0, 3)
    .map((p, index) => `${formatProgramBadge(p, index + 2)}(${p.remaining}/${p.total})`)
    .join(", ");
  const extra = omitted > 0 ? (zh ? ` +${omitted}个` : ` +${omitted} more`) : "";
  return zh ? ` · 另在场程序(${totalOther}): ${shown}${extra}` : ` · other active(${totalOther}): ${shown}${extra}`;
}

function bodyLedgerOnlyLine(inFlight: InFlightProgrammeReading | undefined, zh: boolean): string {
  if (inFlight === undefined) return "";
  const active = inFlight.programmes.filter((p) => p.remaining > 0);
  if (active.length === 0) return "";
  const primary = active[0]!;
  const others = active.slice(1);
  const badge = formatProgramBadge(primary, 1);
  const otherClause = formatConcurrentProgramsClause(others, inFlight.omittedProgrammes, zh);
  return zh
    ? `身体: 推进程序 ${badge}（余 ${primary.remaining}/${primary.total} 步）${otherClause}`
    : `body: advancing ${badge} (${primary.remaining}/${primary.total} left)${otherClause}`;
}

function bodyExecutingLine(
  execution: NonNullable<Snapshot["activeExecution"]>,
  zh: boolean,
  inFlight?: InFlightProgrammeReading,
): string {
  const phase = typeof execution.phase === "string" && execution.phase.length > 0 ? `/${execution.phase}` : "";
  const takeover = execution.interruptible === undefined ? "未知" : execution.interruptible ? "是" : "否";
  const why =
    execution.interruptible === undefined
      ? zh
        ? "（快照没发布 interruptible）"
        : " (the snapshot published no interruptible flag)"
      : "";
  const active = inFlight?.programmes.filter((p) => p.remaining > 0) ?? [];
  const primary = active.find((p) => p.nodes.some((n) => n.actionId === execution.action)) ?? active[0];
  const others = primary === undefined ? [] : active.filter((p) => p !== primary);
  const programClause =
    primary === undefined
      ? ""
      : zh
        ? ` · 所属程序 ${formatProgramBadge(primary, 1)}（余 ${primary.remaining}/${primary.total} 步）`
        : ` · program ${formatProgramBadge(primary, 1)} (${primary.remaining}/${primary.total} left)`;
  const otherClause =
    primary === undefined ? "" : formatConcurrentProgramsClause(others, inFlight?.omittedProgrammes ?? 0, zh);
  return zh
    ? `身体: 执行中 ${execution.action}（${execution.state}${phase}）${programClause}${otherClause} · 可由指令接管: ${takeover}${why} · 下一步: ${
        execution.interruptible === true ? BODY_WAY_FORWARD_ZH.retry_now : BODY_WAY_FORWARD_ZH.await_settlement
      }`
    : `body: running ${execution.action} (${execution.state}${phase})${programClause}${otherClause} · command can take over: ${
        execution.interruptible === true ? BODY_WAY_FORWARD_EN.retry_now : BODY_WAY_FORWARD_EN.await_settlement
      }${why}`;
}

/** The line a hold renders as, so each of its three halves is spelled once. */
function bodyHoldLine(hold: BodyHold, holder: string, zh: boolean, unknownWhy = "", holdNote = ""): string {
  const takeover =
    hold.takeover === undefined
      ? `${zh ? BODY_WAY_FORWARD_ZH.unknown : BODY_WAY_FORWARD_EN.unknown}${unknownWhy}`
      : hold.takeover
        ? zh
          ? "是"
          : "yes"
        : zh
          ? "否"
          : "no";
  const next = (zh ? BODY_WAY_FORWARD_ZH : BODY_WAY_FORWARD_EN)[hold.next];
  return zh
    ? `身体: 忙 · 持有: ${holder} · 可由指令接管: ${takeover} · 下一步: ${next}${holdNote}`
    : `body: busy · held by: ${holder} · command can take over: ${takeover} · next: ${next}${holdNote}`;
}

/**
 * Whether the map she is standing on has a kitchen.
 *
 * `cookingStationTargets` is the Mod's own scan of the CURRENT map for the vanilla kitchen action tile
 * (`DiscoverCookingStationTargets`), so it is the world's answer to "is there a stove here". It is also the only
 * published answer to the farmhouse's own form: the house gains its kitchen WITH its upgrade, so a fact rendered
 * from this list follows the house instead of stating a fixed fact that becomes a lie the day it is upgraded.
 * Measured 2026-11-05 (day 2, 18:00, starter farmhouse): "六点了，锅里没东西可下，我烧壶水泡点茶对付一口算了" -
 * nothing in the line contradicted the pot, so the pot was invented.
 *
 * ABSENT means the Mod did not measure it, because the family is published only while `cook_recipe` is
 * advertised, and it stays silent; a measured empty list is the answer this fact exists for, exactly as a
 * measured `chestsSummary` zero is. A placed cookout kit is not this fact: the kit is not the house's kitchen.
 */
function formatKitchen(source: GameEnvironmentFactsSource, zh: boolean): string {
  const stations = source.cookingStationTargets;
  if (stations === undefined) return "";
  const hasKitchen = stations.some((station) => station.stationKind === "kitchen");
  if (zh) return hasKitchen ? "厨房: 有" : "厨房: 无";
  return hasKitchen ? "kitchen: yes" : "kitchen: none";
}

/** Which half of the line one fact speaks about: the world she stands in, or her own body. */
type GameEnvironmentFactSubject = "world" | "body";

/**
 * One rendered fact and the half of the line it speaks about.
 *
 * The subject is declared BESIDE the fact it describes, because it is the one thing `boundGameEnvironmentFacts`
 * reads to decide what the byte cap spends first. A fact added to `composeGameEnvironmentFacts` therefore has to
 * state its subject, which is what keeps the drop order a decision instead of the composition order by accident.
 */
export type GameEnvironmentFact = Readonly<{ text: string; subject: GameEnvironmentFactSubject }>;

/** A fact about the world she stands in: the clock, the map, who is near, what is ready. */
function worldFact(text: string): GameEnvironmentFact {
  return { text, subject: "world" };
}

/** A fact about her own body - what she is holding, her stamina - which the line must lose last. */
function bodyFact(text: string): GameEnvironmentFact {
  return { text, subject: "body" };
}

/**
 * Drops whole facts while the line is over its byte cap. Every fact is dropped rather than
 * truncated: half a name reads as a shorter name.
 *
 * THE DROP ORDER IS DECLARED, NOT THE ORDER THE FACTS HAPPEN TO BE COMPOSED IN: world facts go first, from the
 * end of the line backwards, and the facts about her own BODY are dropped only once no world fact is left. The
 * accidental order spent stamina first, because it is composed last - so the one fact about her body was what a
 * long world line cost her. An arithmetic argument that the rest "fits" cannot hold the line: a snapshot can
 * always hand it one more world fact than it has room for (the interactable-tiles block is the next one), while
 * the subject declared beside each fact is a rule a new fact cannot be added without answering.
 *
 * It also reports WHAT it dropped, in the order the facts appear in the line. The rendered line cannot say what
 * was cut out of it (`joinBoundedFacts` only ever returns the survivors), so "did the block ever exceed the cap,
 * and what was lost" is answerable only from here - which is why the observer below is built on this rather than
 * on the joined string.
 */
function boundGameEnvironmentFacts(
  facts: readonly GameEnvironmentFact[],
): Readonly<{ kept: string[]; dropped: string[] }> {
  const bytesOf = (kept: readonly GameEnvironmentFact[]): number =>
    Buffer.byteLength(kept.map((fact) => fact.text).join("；"), "utf8");
  const kept = [...facts];
  // Both lists are copies, so reversing them cannot touch the caller's own composition order.
  const dropOrder = [
    ...facts.filter((fact) => fact.subject === "world").reverse(),
    ...facts.filter((fact) => fact.subject === "body").reverse(),
  ];
  const dropped: GameEnvironmentFact[] = [];
  for (const fact of dropOrder) {
    if (kept.length <= 1 || bytesOf(kept) <= MAX_GAME_ENVIRONMENT_FACTS_BYTES) break;
    kept.splice(kept.lastIndexOf(fact), 1);
    dropped.push(fact);
  }
  return {
    kept: kept.map((fact) => fact.text),
    dropped: dropped.sort((left, right) => facts.indexOf(left) - facts.indexOf(right)).map((fact) => fact.text),
  };
}

function joinBoundedFacts(facts: readonly GameEnvironmentFact[]): string {
  return boundGameEnvironmentFacts(facts).kept.join("；");
}

/**
 * Every fact this snapshot could render, in the order the line prints them, each with the half of the line it
 * speaks about.
 *
 * Two of them are about her own BODY - what she is holding and her stamina - and they keep the positions they
 * have always had, because the line's reading order is a product decision. Its LOSS order is the invariant: see
 * `boundGameEnvironmentFacts`.
 */

/**
 * WHERE IN THE MINE, and how far the elevator already admits her.
 *
 * <p>
 * MEASURED `multiplayer-loop-43288935` day 3: the day was a ladder descent, she entered the mine, and she never
 * submitted a single `exit_mine` - while no line of `<world-state>` said which depth she was at. A ladder is only
 * meaningful against the floors she has reached, so the depth and the elevator's reach print together: the first is where
 * she is, the second is what her own `Farmer.deepestMineLevel` will carry her back to.
 * </p>
 *
 * <p>
 * ABSENT IS THE SURFACE, and that renders nothing at all: level 0 does not exist, so a snapshot with no `mineLevel` is a
 * snapshot on the farm, not a mine at level zero.
 * </p>
 */
export function formatMineDepth(
  source: Pick<GameEnvironmentFactsSource, "mineLevel" | "deepestMineLevel">,
  zh: boolean,
): string {
  const level = source.mineLevel;
  if (typeof level !== "number" || !Number.isSafeInteger(level) || level < 1) return "";
  const reached = source.deepestMineLevel;
  const here = zh ? `矿洞第 ${String(level)} 层` : `floor ${String(level)} of the mines`;
  if (typeof reached !== "number" || !Number.isSafeInteger(reached) || reached < level) return here;
  return zh ? `${here}（电梯可到第 ${String(reached)} 层）` : `${here} (the elevator reaches floor ${String(reached)})`;
}

export function composeGameEnvironmentFacts(
  source: GameEnvironmentFactsSource,
  zh: boolean,
): readonly GameEnvironmentFact[] {
  return [
    worldFact(formatGameClock(source.timeOfDay, zh)),
    worldFact(formatGameDate(source.dayOfMonth, source.seasonIndex, source.year, zh)),
    worldFact(formatGameWeather(source.weather, zh)),
    worldFact(`${formatGameLocation(source.location, zh, source.locationDisplayName ?? undefined)}`),
    worldFact(formatGameTile(source.tile, zh)),
    worldFact(formatMineDepth(source, zh)),
    worldFact(formatKitchen(source, zh)),
    bodyFact(formatHeldTool(source, zh)),
    bodyFact(formatOtherToolLevels(source, zh)),
    worldFact(formatNearbyVillagers(source, zh)),
    worldFact(formatUnwateredCrops(source, zh)),
    worldFact(formatChestsSummary(source, zh)),
    bodyFact(formatGameStamina(source.stamina, source.exhausted, zh, source.maxStamina)),
  ].filter((fact) => fact.text !== "");
}

export function formatGameEnvironmentFacts(source: GameEnvironmentFactsSource, zh: boolean): string {
  const facts = composeGameEnvironmentFacts(source, zh);
  return facts.length === 0 ? "" : joinBoundedFacts(facts);
}

/** One rendered block plus what the byte cap cost it, as the record's reader needs it. */
export type GameEnvironmentFactsRender = Readonly<{
  /** The exact line the provider returns; `""` when the snapshot carries no facts at all. */
  text: string;
  bytes: number;
  /** Facts the cap dropped, in the order the line prints them. World facts are spent before body facts. */
  dropped: readonly string[];
}>;

/**
 * The same line `formatGameEnvironmentFacts` prints, with the parts of it a READER cannot recover:
 * its exact byte cost and the facts the cap removed to reach it.
 *
 * Deliberately shares every formatter with `formatGameEnvironmentFacts` rather than re-deriving the
 * facts: two implementations of the same line would let the record disagree with the prompt it claims
 * to describe, which is the one thing that would make this record worthless.
 */
export function renderGameEnvironmentFactsObservation(
  source: GameEnvironmentFactsSource,
  zh: boolean,
): GameEnvironmentFactsRender {
  const bounded = boundGameEnvironmentFacts(composeGameEnvironmentFacts(source, zh));
  const text = bounded.kept.join("；");
  return Object.freeze({ text, bytes: Buffer.byteLength(text, "utf8"), dropped: Object.freeze(bounded.dropped) });
}

// ---------------------------------------------------------------------------------------------------------------
// The nearby target families.
//
// WHY THIS EXISTS AT ALL. Measured 2026-11-10 (`round44`): 31 of 109 turns called `stardew_observe`, and a snapshot was
// already in the batch that opened 28 of them. So the per-turn state block was not missing - it was missing the thing
// she acts ON. Zero of those 31 batches named a single target tile, because every family below was withheld from the
// per-turn block on the argument that a 64-row family is ~5.7 KB (`snapshot-projection-coverage.ts`). The argument was
// right about the bytes and wrong about the answer: she asked the Mod for the objects, 25 s a turn, 53% of a run.
//
// WHAT REPLACES IT. Coordinates only, nearest first, six per family, with the remainder COUNTED. A family of 64 weed
// tiles prints as 36 bytes instead of 5.7 KB, and the observation is then a refinement rather than the first look.
// ---------------------------------------------------------------------------------------------------------------

/**
 * The target families whose label NAMES A PLACE, with the map it names and the role word that follows that name.
 *
 * ONE WORD PER PLACE, AND IT IS THE WORLD'S. MEASURED `round77`, day 2: the block printed `矿洞入口` over the mine
 * entrance, she copied the place word out of it as `stardew_find_destination("矿洞")`, and the answer was
 * `乔迪，肯特和山姆的家` - a villager's house - because no destination declares 矿洞. The game calls that place 矿井
 * (`Data/Locations["Mine"].DisplayName`, `StringsFromCSFiles:MapPage.cs.11098`), which is the name the Mod's
 * destination directory publishes as that place's canonical label and the name `位置:` already prints when she is
 * standing in it. 矿洞 was THIS file's own word: a word no derivation from location data can produce, and a word the
 * search index cannot hold is a place she cannot ask for.
 *
 * SO THE CATALOGUE'S SPELLING WINS, and it is spelled once: a label is `LOCATION_NAMES_ZH`'s name for the place plus
 * the role of the thing standing there, so no entry can coin a second word for the place. The alignment lives here
 * because the Host owns the words she reads while the Mod owns the names it matches - and a synonym table on the Mod
 * side would have to grow a row for the next place, which design 3.1 already rejected.
 *
 * `world-state-place-word-findability.test.ts` reads the word the block ACTUALLY prints back through this table, so a
 * family declared here without its label, or a label spelled by hand, fails there naming the word and the place.
 */
export const TARGET_FAMILY_PLACES = Object.freeze({
  mineElevatorFloorTargets: Object.freeze({ map: "Mine", role: "电梯" }),
  mineEntranceTargets: Object.freeze({ map: "Mine", role: "入口" }),
});

/** `<the world's own name for the place><the role>`: how a label names a place without inventing a word for it. */
function placeLabel(place: Readonly<{ map: string; role: string }>): string {
  return `${gameLocationName(place.map, true)}${place.role}`;
}

/**
 * The Chinese noun for every coordinate family the wire publishes.
 *
 * THE POPULATION IS THE WIRE'S ROW SHAPE, not this table and not a name suffix: `fact-brief.private.test.ts` reads
 * `protocol/bridge-v1.schema.json` for the array families whose rows carry `x` and `y` - the two keys this line prints -
 * and fails by name when one of them has no label here and no entry in `NON_ROW_FAMILIES`. The gate this replaces
 * filtered `SNAPSHOT_KEYS` on `/(?:Targets|Sites|Slots)$/`, which could not see `soilTiles` - the only family spelled
 * `*Tiles`, and the whole target list of `till_soil` - so the one ground she can hoe was structurally unprintable.
 */
export const TARGET_FAMILY_LABELS: Readonly<Record<string, string>> = Object.freeze({
  doorTargets: "门",
  refillWateringCanTargets: "可灌满水的地方",
  waterTargets: "可下竿的水面",
  // ONE FAMILY, TWO KINDS, AND THE ROW SAYS WHICH. The label names the act's subject (a loose thing lying there to be
  // picked up); the kind word below says whether the row is a forageable object standing on the map or a chunk of ground
  // debris. Two families here used to make that a choice for the caller.
  itemTargets: "可捡的东西",
  cropTargets: "作物",
  petBowlTargets: "宠物碗",
  slimeHutchTroughTargets: "史莱姆槽",
  // NOT `已播种的地`. The family is "nearby EMPTY HoeDirt targets paired with a live inventory seed slot"
  // (`protocol.ts`), so a label that calls them sown states the opposite of its own rows: measured 2026-11-18
  // (`round76`, turns 3-4), the block printed this word over (65,20) (64,19) (65,19)... and her own rectangle read
  // answered `hoed=yes watered=no crop=no`. `world-state-observation-agreement.test.ts` holds every label that
  // asserts a state to the rows it prints beside it.
  seedTargets: "可播种的地",
  fertilizerTargets: "可施肥的地",
  woodFenceTargets: "木栅栏",
  woodFenceResultTargets: "栅栏改过的位置",
  crabPotPlacementTargets: "可放蟹笼的水面",
  crabPotResultTargets: "蟹笼里的东西",
  // ONE pot, one row: the state that decides whether she baits it or collects from it is the row's own
  // (`needsBait`/`readyToCollect`), so the family word names the object and the row states which state it is in.
  crabPotTargets: "蟹笼",
  baitCrabPotResultTargets: "投过饵的蟹笼",
  debrisTargets: "杂草碎石",
  rockSourceTargets: "石头",
  hoeDirtTargets: "地块",
  // THE SITE, NOT THE TILE. This family publishes ground the Hoe still admits, so a tilled tile is never one of its
  // rows - that is `hoeDirtTargets`' subject. Measured `round80`: the family used to publish BOTH states, a worked 10x3
  // block answered thirty rows of `hoeDirt: true`, and the line printed 「可锄的地块 (62,18) …」 over a block already under
  // the Hoe; she tilled it again and `till_soil` answered `soil_already_tilled` 54 times in eighteen minutes.
  // (`ROW_STATE_FIELDS`).
  soilTiles: "可锄的地",
  artifactSpotTargets: "可疑的土堆",
  artifactSpotResultTargets: "挖开过的土堆",
  machineTargets: "机器",
  treeChopSourceTargets: "树",
  treeChopResultTargets: "砍倒的树",
  treeSaplingTargets: "小树苗",
  weedTargets: "杂草",
  grassTargets: "草丛",
  caskTargets: "木桶",
  mannequinTargets: "人形架",
  signTargets: "告示牌",
  siloTargets: "筒仓",
  lanternSlots: "灯笼位",
  npcRelationshipTargets: "村民",
  // NOT a target word, and not a second spelling of `村民`. This family is the other HUMAN players in a co-op session, and
  // no published action takes a person as its target, so the label carries the refusal itself: the model may read who is
  // standing beside her and must not write a plan node aimed at them. Measured: the observation published crops, weeds,
  // objects, chests, animals, villagers, buildings and ground and nothing that was the player standing next to her.
  otherFarmers: "旁边的人",
  // ONE FAMILY, TWO KINDS, AND THE ROW SAYS WHICH. The label names the act's subject (a creature you can pet); the
  // kind word below says whether the row is the household pet or barn/coop stock, which is the fact that decides the
  // native seam the Mod runs. Two families here used to make that a choice for the caller.
  petTargets: "动物",
  animalProductTargets: "可收的畜产品",
  feedTroughTargets: "饲料槽",
  chests: "箱子",
  foodTargets: "食物",
  shippingBinTargets: "出货箱",
  craftingRecipeTargets: "可做的配方",
  cookingRecipeTargets: "可做的菜",
  cookingStationTargets: "灶台",
  shopTargets: "商店",
  mineElevatorFloorTargets: placeLabel(TARGET_FAMILY_PLACES.mineElevatorFloorTargets),
  animalDoorTargets: "畜舍门",
  fishPondTargets: "鱼塘",
  buildingChestTargets: "建筑里的箱子",
  obeliskTargets: "方尖碑",
  minecartTargets: "矿车",
  bushTargets: "灌木",
  fruitTreeTargets: "果树",
  pedestalTargets: "基座",
  fenceGateTargets: "栅栏门",
  worldObjectTargets: "可交互的物件",
  farmBuildingTargets: "农场建筑",
  dailyQuestTargets: "日常委托",
  specialOrderTargets: "特别订单",
  museumRewardTargets: "博物馆奖励",
  colorTargets: "可染色处",
  tailoringTargets: "缝纫台",
  wearableTargets: "可穿的衣物",
  warpItemTargets: "传送物品",
  panSites: "可淘金点",
  mailboxTargets: "邮箱",
  raftTargets: "木筏",
  horseTargets: "马",
  mineEntranceTargets: placeLabel(TARGET_FAMILY_PLACES.mineEntranceTargets),
});

/**
 * WHERE A PLACE WORD IS A KEY, AND WHERE IT IS ONLY SPEECH.
 *
 * <p>
 * MEASURED `round77`, day 2: the block printed `矿洞入口` over the mine entrance and she copied the place word out of it
 * as `stardew_find_destination("矿洞")`; the search answered a villager's house, because no destination declares 矿洞. The
 * label was wrong - `TARGET_FAMILY_PLACES` above carries the argument and the fix. ONE FILE OVER, THE SAME WORD IS RIGHT:
 * the Stardew conduct floor tells her to say `矿洞第 10 层 / floor 10 of the mines` rather than a map id, which is how a
 * person says a place - and a hygiene pass that deleted every `矿洞` would have taken the character's own line with it.
 * Nothing in the product could tell the two uses apart, which is the defect this declaration removes.
 * </p>
 *
 * <p>
 * A place word is a KEY where the product offers it AS A NAME - a value something later has to copy and an action has to
 * find again:
 * </p>
 * <ul>
 * <li>`rowLabel` - the label printed beside a row of a place's family. `矿洞入口` was one, and reading it is how she got
 * the word she searched for.</li>
 * <li>`standingPlace` - the value of `位置:`, the name of the map she is standing in, which is the same name the search
 * answers to.</li>
 * <li>`searchQuery` - a query an instruction hands the action that resolves names; `destinationQueriesIn` reads those.</li>
 * </ul>
 *
 * <p>
 * Everywhere else a place word is SPEECH, and the line is drawn on the real text rather than in principle: the default
 * companion's world book says `适合带镐前往矿洞深层探索开辟电梯`, a sentence that sends her somewhere by that word and is
 * still prose - no search is ever handed it, and refusing it would demand the lore be renamed. Speech is never held to the
 * catalogue: the gate that reads this declaration counts it and asserts nothing about it, because a companion whose own
 * vocabulary is refused her has been broken by the check, not fixed.
 * </p>
 */
export type PlaceWordKeySlot = "rowLabel" | "standingPlace" | "searchQuery";

/** The three spellings an instruction uses to hand `find_destination` a query: a call, a field, an assignment. */
const DESTINATION_QUERY = /find_destination\s*(?:\(\s*|[：:=]\s*)["'`「]?([^\s)"'`」,;，。]+)/gu;

/**
 * The queries an instruction hands `find_destination`, in the order it writes them.
 *
 * A place word inside one is a KEY: it is the exact string the search will be asked for, so it has to be the string the
 * world answers to. The same word in the sentence around the query is speech - a walkthrough saying where she went, a
 * rule showing how to say a place out loud - and this reader returns nothing for it, because an instruction that is
 * talking about a place is not asking the search for one.
 */
export function destinationQueriesIn(text: string): readonly string[] {
  return Object.freeze([...text.matchAll(DESTINATION_QUERY)].map((match) => match[1]!.trim()));
}

/**
 * The wire families the nearby-target line does not print as rows, each with the reason it is not one.
 *
 * Not an exemption from the label table: the gate above refuses a coordinate family with neither, so a family has to
 * answer here too. A reason naming another renderer is the record that someone looked at where the fact does print;
 * a reason nobody can check any more is a second spelling of a withheld fact.
 */
export const NON_ROW_FAMILIES: Readonly<Record<string, string>> = Object.freeze({
  inventorySlots: "a capacity number; the pack itself is rendered from `inventoryItemFacts`",
  toolSlots:
    "the tool bag, which is not a set of places: every tool it holds prints its own word and upgrade level beside the held one - `formatHeldTool` states the tool in her hand and `formatOtherToolLevels` states the rest, both from the slot rows (`slot`/`label`/`category`/`upgradeLevel`) rather than from a coordinate",
  villagerWhereabouts:
    "every loaded map's villagers, printed by `formatNearbyVillagers` on this same line; `npcRelationshipTargets` is the radius-bounded family an action names",
  fixedInteractionPoints:
    "the map's own fixed interaction points - a mine ladder, a bed - each with a closed `kind`. No published action declares it as its target family (`mineEntranceTargets` and `doorTargets` are the families actions name), so it reaches her through the observation instead of the per-turn line",
  seedSupplyTargets:
    "a supply row is (a seed she HOLDS x a shop that stocks it), so an empty array means she holds no plantable seed - not that no shop is here. Reading it as a place produced `这一带没有：卖种子的地方` on a farm with sixty-two tiles under the Hoe, which is a reason to walk away rather than a fact. The seed half prints as `种子: …` on this same line (`formatHeldSeeds` in `fact-brief.ts`), and a row names a counter only for a seed she already holds, so a zero-seed actor has no place to be pointed at",
});

/**
 * Target families retained in `TARGET_FAMILY_LABELS` for on-demand lookup/selection, but suppressed from per-turn
 * `<world-state>` (`composeNearbyTargets`): ephemeral `*ResultTargets`, non-spatial menus/recipes/quests/gear, and
 * chest cosmetic overlays.
 */
export const PER_TURN_OMITTED_TARGET_FAMILIES: Readonly<Record<string, string>> = Object.freeze({
  woodFenceResultTargets: "result_record",
  crabPotResultTargets: "result_record",
  baitCrabPotResultTargets: "result_record",
  artifactSpotResultTargets: "result_record",
  treeChopResultTargets: "result_record",
  foodTargets: "non_spatial_catalog",
  craftingRecipeTargets: "non_spatial_catalog",
  cookingRecipeTargets: "non_spatial_catalog",
  lanternSlots: "non_spatial_catalog",
  wearableTargets: "non_spatial_catalog",
  warpItemTargets: "non_spatial_catalog",
  dailyQuestTargets: "non_spatial_catalog",
  specialOrderTargets: "non_spatial_catalog",
  museumRewardTargets: "non_spatial_catalog",
  tailoringTargets: "non_spatial_catalog",
  colorTargets: "redundant_overlay",
  farmBuildingTargets: "landmark_topology",
});

/** High-signal ambient spatial families reported on `这一带没有：` when published empty in `<world-state>`. */
export const WORLD_STATE_EMPTY_SUMMARY_FAMILIES: ReadonlySet<string> = new Set([
  "soilTiles",
  "hoeDirtTargets",
  "cropTargets",
  "seedTargets",
  "waterTargets",
  "refillWateringCanTargets",
  "itemTargets",
  "shippingBinTargets",
  "chests",
  "npcRelationshipTargets",
]);

/** Spatial entity families carrying concrete `displayName` on rows without requiring `candidate.kind`. */
export const NAMED_ENTITY_ROW_FAMILIES: ReadonlySet<string> = new Set([
  "itemTargets",
  "cropTargets",
  "rockSourceTargets",
  "machineTargets",
  "animalProductTargets",
  "chests",
  "obeliskTargets",
]);

/**
 * The families whose rows the line reports a WITHHELD COUNT for, and the envelope it cuts them to.
 *
 * Every other row family is already radius-bounded on the Mod side (`TargetDiscoveryRadius`, six tiles), so the line
 * prints what it is given and the Mod's own cap is the family's declared `maxItems` - a bound no reachable world reaches.
 * `farmBuildingTargets` is the exception in both directions: `DiscoverBuildFarmBuildingTargets` walks
 * `location.buildings` with no radius test (`farmhandtargetdiscovery.cs`), because the family is also the commission's site
 * list. Measured `round98`: the greenhouse's footprint began three tiles from her and its ORIGIN corner - the only tile the
 * row publishes - was eight away, so a rule that measured the origin would have called the building she was standing
 * against "far" while printing a coop forty tiles across the farm as "near". So that family is cut HERE, on the footprint
 * (see `footprintDistance`), and the count it costs is stated on the line.
 *
 * `otherFarmers` has the other half only. It needs no Host-side cut - the Mod applies the same six-tile window - but it
 * does need its omission count printed: another human standing across the farm is a person she cannot see, and a family of
 * `[]` with no count beside it reads as "nobody else is on this farm", which is the false zero `待浇水作物: 0` was.
 *
 * `unpublished` is the rows the MOD's own window or cap left out of the family altogether, and a bounded list has to state
 * it beside itself or a farm at the cap reads as a farm with exactly that many subjects.
 */
type LocalBounds = Readonly<{ radius?: (snapshot: Snapshot) => number; unpublished: (snapshot: Snapshot) => number }>;

const FAMILY_LOCAL_BOUNDS: Readonly<Record<string, LocalBounds>> = Object.freeze({
  farmBuildingTargets: Object.freeze({
    // THE WINDOW THE OBSERVATION LOOKED THROUGH, from the observation: this family is the one the Mod publishes for the
    // whole location, so the cut is this line's own and the number must be the one the Mod's other families were cut to.
    radius: (snapshot: Snapshot): number => snapshot.discoveryRadius,
    unpublished: (snapshot: Snapshot): number => {
      const count = snapshot.farmBuildingTargetsOmitted;
      return typeof count === "number" && Number.isSafeInteger(count) && count > 0 ? count : 0;
    },
  }),
  // The same count for the people beside her, with no cut of this line's own: `DiscoverOtherFarmers` applies the radius
  // the Mod uses for every entity family, and this line prints the rows it was given.
  otherFarmers: Object.freeze({
    unpublished: (snapshot: Snapshot): number => {
      const count = snapshot.otherFarmersOmitted;
      return typeof count === "number" && Number.isSafeInteger(count) && count > 0 ? count : 0;
    },
  }),
});

/**
 * The word one family's row prints for its `kind`, when the family's rows are not all the same thing.
 *
 * `TARGET_FAMILY_LABELS` names the family (`农场建筑`), and `farmBuildingTargets` publishes two things under that one
 * word: `built` is a structure standing on the map, `build_site` is a free footprint the named type COULD go on
 * (`protocol.ts:1333`). A line that printed both as `农场建筑 谷仓 (…)` says a barn is there when the barn is a plan,
 * which is the same defect as reading a building as its own porch one layer down. An empty word prints nothing, so the
 * standing building - the ordinary row - keeps the shape it had.
 */
const ROW_KIND_WORDS: Readonly<Record<string, Readonly<Record<string, string>>>> = Object.freeze({
  farmBuildingTargets: Object.freeze({ built: "", build_site: "空地" }),
  // ONE ROW, ONE CREATURE, AND THE KIND IS A FACT THE ROW PRINTS. `petTargets` publishes a household `Pet` and the
  // barn/coop `FarmAnimal`s, and the caller has to be able to read which is which without knowing either collection: the
  // row's own `kind` (the seam the Mod runs) is printed as its kind word.
  petTargets: Object.freeze({ pet: "宠物", farm_animal: "牲畜" }),
  // ONE LOOSE THING, ONE ROW, AND THE KIND IS A FACT THE ROW PRINTS. `itemTargets` publishes a forageable object standing
  // on the map and the chunks of ground debris, and "a daffodil by the path" and "the copper she just mined" are the same
  // act with different walks: the row's own `kind` (the seam the Mod runs) is printed as its kind word.
  itemTargets: Object.freeze({ forage: "野物", item: "地上的物品" }),
  // ONE FAMILY, TWO DIRECTIONS, AND THE KIND IS WHAT THE CALLER CHOOSES BY. A mine floor publishes its way out (Buildings
  // tile 115, owned by `exit_mine`) and, once a stone is broken, its way down (tile 173, owned by `enter_mine`) under
  // ONE family, and the two actions are mutually exclusive - each refuses the other's tile by name. MEASURED round
  // f4c1fc76 (2026-12-08): 317 snapshots printed `矿洞入口 (10,3)` and `(7,15)` with nothing between them, she pressed the
  // exit ladder with `exit_mine`, the engine's own `ExitMine` question took her to the surface, and the day's
  // `deepestMineAtLeast: 2` was unreachable - 293 `mineLevel` readings, every one `1`. The map's own entrance tile keeps
  // the empty word, because the family label is already the word for it.
  mineEntranceTargets: Object.freeze({ entrance: "", exit: "出矿梯→use_mine_ladder", descent: "下层梯→enter_mine" }),
});

/**
 * Where a `Tree` stops being a sapling: growth stages 0-4 are the sapling's phases and 5 is the first standing tree, so the
 * one row that carries every phase has to compare against it rather than say 「树」 for all of them.
 */
const MATURE_TREE_GROWTH_STAGE = 5;

/**
 * A mature tree's starting durability (`Tree.cs`): `health` below it means swings have landed, so the row prints what is
 * left instead of spending prose on an undamaged tree.
 */
const MATURE_TREE_HEALTH = 10;

/** Tiles one family names before it counts the rest. Six fits a plan; a 64-row patch does not fit a prompt. */
export const MAX_TARGET_TILES_SHOWN = 6;

/** Strips one family names before it counts the rest: two boxes is one plan's worth, a list of them is a map. */
const MAX_TARGET_BLOCKS_SHOWN = 2;

/** Families the line names before it counts the rest. The non-empty ones are taken first. */
export const MAX_TARGET_FAMILIES_SHOWN = 12;

/** Families named on a counting line - the one "nothing here" line, or the one the family cap left out - before that line counts the rest. */
export const MAX_COUNTED_FAMILIES_NAMED = 8;

/**
 * How a row spells the tile it stands on, in the wire's own field names - the renderer's whole placement contract.
 *
 * `<p>`
 * TWO SPELLINGS, ONE FACT. Seventy-two families name the tile `x`/`y`; `warps` and `doorTargets` name their SOURCE tile
 * `sourceX`/`sourceY` (`isWarp` in `protocol.ts`, and the Mod's `FarmhandActionArgument` for `move_to_tile` says the
 * argument is "copied exactly from the `sourceX` and `sourceY` of a `doorTargets` entry"); and `shopTargets` names the
 * TILE THE KEEPER STANDS ON `ownerTileX`/`ownerTileY`, which is the tile the actor has to reach before the counter opens
 * at all. Reading only the first pair
 * was not a formatting choice: measured 2026-11-23 on `round62`'s own snapshot, the FarmHouse door sat at (3,12)
 * - Chebyshev 4 from her, inside the radius-6 discovery envelope - and the block printed no door at all, because every
 * row of that family failed the `x`/`y` test and was dropped by `continue`. The counts agreed with the silence: `total`
 * read 1, `omitted` read 1, and the family printed on neither line, so nothing said a door existed.
 * </p>
 * `<p>`
 * `targetX`/`targetY` ARE NOT THIS PAIR. They are the arrival tile on the DESTINATION map, so printing them as where the
 * door is would move the door to the far side of it. Only the source pair is a tile in the map she is standing in.
 * </p>
 * `<p>`
 * This table is the placement contract the gate `tools/check-inventory-row-field-rendering.mjs` crosses with the wire's
 * row records: a family in `TARGET_FAMILY_LABELS` whose rows carry neither pair is a family this line cannot place a
 * single row of, and it fails there by name instead of printing nothing.
 * </p>
 */
export const ROW_TILE_FIELD_PAIRS: readonly (readonly [string, string])[] = Object.freeze([
  Object.freeze(["x", "y"] as const),
  Object.freeze(["sourceX", "sourceY"] as const),
  Object.freeze(["ownerTileX", "ownerTileY"] as const),
]);

/**
 * The words for what a tile's GROUND is, printed before the state it is in because the ground is what decides.
 *
 * <p>
 * THE VALUES ARE THE MOD'S, THE WORDS ARE OURS, and the mapping is one-way on purpose: the Mod publishes the engine's
 * own ground words (`stone`, `wood`, `grass`, `dirt`, a laid `path`, and `soil` for a tile whose map declares no surface
 * word), and this table is the only place they become Chinese. Measured `round98` (2026-11-23): the greenhouse's stone
 * doorstep at `29,17` published `hoeDirt: true` exactly as a field tile does, so the line said 「地块 (29,17) 已锄 true」
 * over a doorway - the one fact that decided whether to sow was in no sentence she read.
 * </p>
 *
 * <p>
 * A WORD THIS TABLE HAS NOT MET PRINTS VERBATIM rather than nothing: the Mod owns the vocabulary, and a surface we cannot
 * name is a fact worth reading in the engine's own spelling - the rule `hoursUnknown` and `displayName` already follow.
 * `not_measured:<x>,<y>:<why>` prints verbatim for the same reason: the tile was not measured, and saying so is the
 * whole point of publishing it.
 * </p>
 */
export const SURFACE_LABELS: Readonly<Record<string, string>> = Object.freeze({
  soil: "土地",
  dirt: "泥地",
  // Engine `Back.Type=Grass` (`GameLocation.playTerrainSound`, not visual greenness): e.g. Farmhouse apron y=17 looks brown
  // yet carries `Type=Grass` without `Diggable`, so `tileTillableWord` must never hide `不可锄` on it.
  // AND IT IS GROUND, NEVER WORK: a mowable tuft is the OCCUPANT word `grass` (`TileOccupantKind.Grass`, what `cut_grass`
  // removes), which groups under its own kind header, while this word only ever labels the surface - a bucket header over
  // empty tiles, or `surface` beside a named occupant - and never stands in for a target a plan may act on.
  grass: "草地",
  stone: "石地",
  wood: "木地",
  path: "铺地",
  water: "水面",
});

/**
 * The one value each family prints beside its row, for a family whose rows are told apart by a state rather than a name.
 *
 * WHY A TABLE AND NOT A GUESS. `nearbyTargetFamilies` prints a row's tile, and adds its `displayName` when the row
 * carries one - which is enough for a family of one kind (weeds, rocks) and for a family of named pieces (furniture).
 * `colorTargets` is neither: its rows are chests the repaint action addresses, and the only thing that distinguishes the
 * row from any other chest is the colour the write would change. Measured on `round62`: the row carried
 * `color: "119,191,255"`, the block printed 「可染色处 (3,7)」, and two predicates then disagreed about one object - the
 * repaint could not be checked from the line, and the same revision printed 「本图箱子: 0」 about that very chest.
 *
 * THE VALUE IS THE WIRE'S OWN, NOT A PALETTE INDEX. `color` is published as `r,g,b`; `color_placed_object` takes
 * `colorSelection`, an index into the game's own `DiscreteColorPicker` palette
 * (`FarmhandActionDefinitions.cs:898`). So the colour she reads here lets her CHECK a repaint and not yet CHOOSE one - a
 * gap in what the Mod publishes, not in this line, and the reason the field prints as its own `r,g,b` rather than a
 * number this file would have to invent.
 */
export const ROW_STATE_FIELDS: Readonly<Record<string, Readonly<{ field: string; label: string }>>> = Object.freeze({
  colorTargets: Object.freeze({ field: "color", label: "色" }),
  // THE TILE'S OWN STATE, ON THE FAMILY THAT PUBLISHES TILES. `watered` is the one state word the line adds; `crop` and
  // `fertilizerId` are facts other families already speak about (a crop row carries the plant, `fertilizerTargets` the
  // offer), so printing them again here would be a second spelling. The site family has no state of its own any more -
  // `soilTiles` names ground the Hoe still admits, and a tilled tile is this family's row.
});

/**
 * The words a farmer row prints for the two closed vocabularies it carries, keyed by the wire's own values.
 *
 * <p>
 * TOTAL RECORDS over each union, so a value added to `otherFarmers.facing`/`.doing` on the Mod side cannot reach this line
 * unnamed: the type stops compiling, and a value this build has not met prints VERBATIM (`farmerWord`) rather than
 * silently vanishing from a row about a person.
 * </p>
 * <p>
 * `not_measured` is a word here like any other, because it is the row's own answer for a fact the engine could not give:
 * `没测到` beside `朝向` or `在做` says the fact was not asked, which is different from `站着没事` - the measured answer
 * that all four of the engine's action predicates said no.
 * </p>
 */
export const FARMER_FACING_WORDS: Readonly<Record<FarmerFacing, string>> = Object.freeze({
  up: "上",
  right: "右",
  down: "下",
  left: "左",
  not_measured: "没测到",
});

export const FARMER_DOING_WORDS: Readonly<Record<FarmerDoing, string>> = Object.freeze({
  fishing: "在钓鱼",
  fishing_reeling: "在收线",
  fishing_caught: "在提鱼",
  watering: "在浇水",
  hoeing: "在锄地",
  chopping: "在砍伐",
  mining: "在挖矿",
  scything: "在割草",
  fighting: "在战斗",
  shooting: "在射击",
  milking: "在挤奶",
  shearing: "在剪羊毛",
  panning: "在淘金",
  using_wand: "在挥法杖",
  using_tool: "在用工具",
  emoting: "在摆手势",
  sitting: "坐着",
  walking: "在走",
  idle: "站着没事",
  not_measured: "没测到",
});

/** The wire's word for "the engine answered: the hand is empty" - a measurement, not silence. */
const FARMER_HELD_NONE = "none";

/** One row's word for a closed-vocabulary field: named when this build knows it, verbatim when it does not. */
function farmerWord(words: Readonly<Record<string, string>>, value: unknown): string {
  if (typeof value !== "string" || value.length === 0) return "";
  return words[value] ?? value;
}

/** A row's field as text, or `undefined` for an absent/blank one - never the word `undefined`. */
function rowText(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

/**
 * The person facts a farmer row prints after its tile: WHO is standing there, which way they look, what they hold, and
 * what they are doing.
 *
 * <p>
 * IT IS THE ROW'S WHOLE REASON FOR EXISTING. `otherFarmers` is the one family whose subject is a person rather than a
 * thing, so the generic sentence - a label, a tile and one state word - would print `旁边的人… (33,17)` and leave out
 * everything a reader would ask next. The four halves are the wire's four answerable facts and nothing more: the name the
 * engine holds for that player, `facing`, the held item's own display name, and `doing` - the first of the engine's action
 * predicates that holds.
 * </p>
 * <p>
 * `none` IS A MEASUREMENT AND PRINTS AS ONE. An empty hand publishes `none` rather than an absent member, so this line can
 * say `空手` - a fact - instead of leaving a silence that reads as "not measured" (`heldQualifiedItemId: none`, which the
 * Mod writes only when `Farmer.CurrentItem` answered null). A field the row genuinely does not carry prints nothing.
 * </p>
 */
function otherFarmerSuffix(candidate: Record<string, unknown>): string {
  const parts: string[] = [];
  const name = rowText(candidate.name);
  if (name !== undefined) parts.push(boundedName(name));
  const facing = farmerWord(FARMER_FACING_WORDS, candidate.facing);
  if (facing !== "") parts.push(`朝向 ${facing}`);
  const held = rowText(candidate.heldDisplayName);
  if (held === FARMER_HELD_NONE) parts.push("空手");
  else if (held !== undefined) parts.push(`拿 ${held}`);
  const doing = farmerWord(FARMER_DOING_WORDS, candidate.doing);
  const emote = rowText(candidate.emote);
  if (doing !== "") {
    if (
      candidate.doing === "emoting" &&
      emote !== undefined &&
      emote !== FARMER_HELD_NONE &&
      emote !== "not_measured"
    ) {
      parts.push(`在做 ${doing}（${emote}）`);
    } else {
      parts.push(`在做 ${doing}`);
    }
  }
  return parts.length === 0 ? "" : ` ${parts.join(" · ")}`;
}

/**
 * The families whose rows print facts ONE `state` field cannot say, by the function that prints them.
 *
 * `ROW_STATE_FIELDS` is one `field`/`label` pair per family, which is exactly right for a family told apart by one state
 * (`colorTargets`' colour, `soilTiles`' `hoeDirt`) and exactly wrong for a family whose subject is a person with four
 * answerable facts. Declared as a table so a second such family arrives without a second branch in the sentence, and so the
 * gate that reads this file by family name can see which families are worded where.
 */
function machineTargetSuffix(candidate: Record<string, unknown>): string {
  const parts: string[] = [];
  if (candidate.collectOutputReady === true || candidate.readyForHarvest === true) {
    parts.push("可收");
  } else if (typeof candidate.minutesUntilReady === "number" && candidate.minutesUntilReady > 0) {
    parts.push(`加工剩${String(candidate.minutesUntilReady)}分`);
  } else if (typeof candidate.loadInputSlot === "number") {
    parts.push("空闲(可投料)");
  } else {
    parts.push("空闲");
  }
  return parts.length === 0 ? "" : ` ${parts.join(" · ")}`;
}

function joinRowStateWords(parts: readonly string[]): string {
  return parts.length === 0 ? "" : ` ${parts.join(" · ")}`;
}

function chestSuffix(candidate: Record<string, unknown>): string {
  return candidate.isFridge === true ? " 冰箱" : "";
}

function signTargetSuffix(candidate: Record<string, unknown>): string {
  const text = signTextLabel(candidate.signText);
  return text === undefined ? "" : ` 字「${text}」`;
}

function siloSuffix(candidate: Record<string, unknown>): string {
  return typeof candidate.hay === "number" ? ` 干草${String(candidate.hay)}` : "";
}

function openStateSuffix(candidate: Record<string, unknown>): string {
  if (candidate.isOpen === true) return " 已开";
  if (candidate.isOpen === false) return " 已关";
  return "";
}

function cropTargetSuffix(candidate: Record<string, unknown>): string {
  const parts: string[] = [];
  // ONE ROW PER CROP TILE, so the suffix states what the tile IS rather than which family published it: the harvest half
  // (dead / scythe / forage / regrows) and the water half (ripe / days left / watered) were two families' suffixes for
  // one entity, and a companion reading only one of them could not tell a watered ripe crop from a dry one.
  if (candidate.dead === true) parts.push("枯萎");
  // A REGROWING CROP IS FULLY GROWN AND NOT READY, and `已熟` said both the same thing. Measured `7773bb92` (atMs
  // 262912): a strawberry picked with `regrows=true;phase_after=5;day_of_phase_after=4` prints `阶段5/5`, so the next
  // observation read a cooling plant as a ripe one and she spent three turns on `harvest_target_unavailable` about the
  // same plant - then did it again in `a28619a4`. Two states, two words.
  const regrowing =
    candidate.fullyGrown === true && candidate.readyForHarvest === false && candidate.regrowsAfterHarvest === true;
  if (regrowing) {
    parts.push("再生冷却");
  } else if (candidate.fullyGrown === true) {
    parts.push("已熟");
  } else if (typeof candidate.daysToHarvest === "number" && candidate.daysToHarvest > 0) {
    parts.push(`剩${String(candidate.daysToHarvest)}天`);
  }
  if (candidate.harvestMethod === "scythe" && candidate.dead !== true) parts.push("需镰刀");
  if (candidate.forageCrop === true) parts.push("野生");
  if (candidate.regrowsAfterHarvest === true && !regrowing) parts.push("再生");
  if (candidate.watered === true) parts.push("已浇水");
  return joinRowStateWords(parts);
}

function hoeDirtSuffix(candidate: Record<string, unknown>): string {
  const parts: string[] = [];
  // BOTH STATES THE TILE DECIDES, in the words the actions use: a watered tile is what `water_crop` refuses, and a tile
  // with a crop on it is what `clear_hoedirt` requires and `plant_seed` refuses. Every boolean the row publishes prints,
  // which is the rule `a_row_states_the_state_its_producer_carries` holds this line to.
  if (candidate.watered === true) parts.push("已浇水");
  if (candidate.crop === true) parts.push("有作物");
  // A TILLED TILE WITH NOTHING ON IT STILL SAYS SO. `soilTiles` publishes ground the Hoe still admits and this family the
  // tile the Hoe opened, so an empty state word left both printing the same words at the same tile: measured, a freshly
  // tilled row and an untouched one were indistinguishable in `<world-state>`.
  if (parts.length === 0) parts.push("已锄");
  return joinRowStateWords(parts);
}

function crabPotSuffix(candidate: Record<string, unknown>): string {
  const parts: string[] = [];
  // ONE ROW STATES WHICH OF THE THREE STATES THE POT IS IN. The two families this replaced could only say why a pot was
  // worth acting on - `有货` or `可投饵` - so a baited pot soaking was absent from the observation entirely, and a state the
  // companion could not read is one it could not plan around.
  if (candidate.readyToCollect === true) {
    const item = rowText(candidate.outputQualifiedItemId);
    const stack = typeof candidate.outputStack === "number" ? `×${String(candidate.outputStack)}` : "";
    parts.push(item === undefined ? "有货" : `有货(${item}${stack})`);
  } else if (candidate.needsBait === true) {
    parts.push("缺饵");
  } else {
    parts.push("泡着");
  }
  return joinRowStateWords(parts);
}

function treeChopSuffix(candidate: Record<string, unknown>): string {
  const parts: string[] = [];
  // ONE ROW, ONE TREE, AND EVERY PHASE IT CAN BE IN. Stumps, saplings, mossy trees and shakeable trees used to be four
  // families, so a row said which of them it was by being in one of them; merged, the row has to say it itself, or a
  // growth-stage-1 sapling and a felled stump both read as the same word.
  const species = rowText(candidate.treeType);
  if (species !== undefined) parts.push(boundedName(species));
  if (typeof candidate.growthStage === "number" && candidate.growthStage < MATURE_TREE_GROWTH_STAGE) parts.push("树苗");
  if (candidate.stump === true) parts.push(`${TREE_STUMP_WORD_BASE}(${TREE_STUMP_KIND})`, TREE_STUMP_CLEAR_WORD);
  if (candidate.tapped === true) parts.push("已挂树液器");
  if (candidate.moss === true) parts.push("青苔");
  // HEALTH IS DURABILITY LEFT, so it is a state word only after the first swing: a mature tree starts at ten and a row
  // that always printed 「剩10斧」 would spend prose on the state that needs no action.
  if (
    typeof candidate.health === "number" &&
    candidate.health > 0 &&
    candidate.health < MATURE_TREE_HEALTH &&
    candidate.stump !== true
  ) {
    parts.push(`剩${String(candidate.health)}斧`);
  }
  if (candidate.hasSeed === true) parts.push(candidate.shakenToday === true ? "种子已摇" : "可摇种子");
  return joinRowStateWords(parts);
}

function farmBuildingSuffix(candidate: Record<string, unknown>): string {
  const parts: string[] = [];
  if (rowText(candidate.displayName) === undefined && rowText(candidate.buildingType) !== undefined) {
    parts.push(boundedName(String(candidate.buildingType)));
  }
  if (typeof candidate.daysOfConstructionLeft === "number" && candidate.daysOfConstructionLeft > 0) {
    parts.push(`施工剩${String(candidate.daysOfConstructionLeft)}天`);
  }
  // THE ANIMAL DOOR, WHEN THERE IS ONE TO SAY: `Building.animalDoorOpen` is the flag `toggle_animal_door` flips, so an
  // open door is the state worth reading - the closed one is the default and prints nothing. Absent is a third answer
  // (the type declares no animal door: a silo, a house) and stays silent, because a missing door is not a closed one.
  if (candidate.animalDoorOpen === true) parts.push("畜门开着");
  return joinRowStateWords(parts);
}

/**
 * The villager's own state beside their tile: asleep, or nothing.
 *
 * `npcRelationshipTargets` is the radius-bounded family an action names, so a row is a place a plan would walk to. A
 * sleeping villager answers no conversation (`NPC.isSleeping`), and that is the whole reason this suffix exists: the
 * per-turn villager line prints names and markers from the roster, not this family's rows.
 */
function npcRelationshipSuffix(candidate: Record<string, unknown>): string {
  return candidate.isSleeping === true ? " 在睡觉" : "";
}

function petTargetSuffix(candidate: Record<string, unknown>): string {
  const parts: string[] = [];
  if (rowText(candidate.displayName) === undefined) {
    const type = rowText(candidate.type);
    if (type !== undefined) parts.push(boundedName(type));
  }
  // THE DAY MARKER IS THE POINT OF THE ROW. `pettedToday` is the day's pet having LANDED - `Pet.lastPetDay` or
  // `FarmAnimal.wasPet` - the fact that stops a second walk to the same animal, and it prints only when true, because an
  // un-petted animal needs no word. `wasAutoPet` is the other marker: the auto-petter already did it, so a manual pet
  // still lands but pays the engine's reduced amount.
  if (candidate.pettedToday === true) parts.push("摸过了");
  else if (candidate.wasAutoPet === true) parts.push("自动摸过");
  // `friendship` IS THE ONE NUMBER THAT DECIDES WHETHER A PET IS WORTH THE WALK: the Mod publishes it because below the
  // petting threshold the animal gains nothing, and a row that only named the species left the companion guessing.
  const friendship = candidate.friendship;
  if (typeof friendship === "number" && friendship > 0) parts.push(`友谊${String(friendship)}`);
  return joinRowStateWords(parts);
}

/** How much grass is under the tile and which kind it is: `clear_weeds` clears a patch, and the kind decides what regrows. */
function grassTargetSuffix(candidate: Record<string, unknown>): string {
  const parts: string[] = [];
  const kind = rowText(candidate.grassType);
  if (kind !== undefined) parts.push(boundedName(kind));
  const weeds = candidate.numberOfWeeds;
  if (typeof weeds === "number" && weeds > 1) parts.push(`×${String(weeds)}`);
  return joinRowStateWords(parts);
}

/** The swings left on a debris clump: `health` is the durability the tool whittles down, so it is a state word only once
 * something has hit it. Which sprite it is (`parentSheetIndex`) is its identity, not something a swing changes. */
function debrisTargetSuffix(candidate: Record<string, unknown>): string {
  const health = candidate.health;
  return typeof health === "number" && health > 0 ? ` 剩${String(health)}下` : "";
}

/**
 * WHAT THE ROW IS, when it is not simply a thing standing there.
 *
 * `kind` is this family's discriminator and `displayName` is the ITEM, so a row for a tile the held item could go on
 * printed as `可交互的物件 熔炉 (2,10)` - a placed furnace, which is what the model believed. Measured 2026-12-04
 * (`multiplayer-loop-dd3a784b`, day 4): three `placement_candidate` rows for the furnace she had just CRAFTED read as
 * three furnaces already standing by the stove, so she never called `place_owned_object` and every `machine_load` on
 * those tiles was refused (`plan_script_target_not_in_the_submitted_snapshot:machineTargets:2,10` x3) - she then told
 * the player "屋里那三台熔炉就摆在炕边，可我伸手过去它连料口都不给我认".
 *
 * ONLY THE KINDS THAT ARE A PLACE OR A STATE SPEAK. `placed_furniture` is a thing where the label already says so,
 * and printing a word for it every turn would be the metronome this renderer exists to avoid.
 */
function worldObjectTargetSuffix(candidate: Record<string, unknown>): string {
  const parts: string[] = [];
  const kind = rowText(candidate.kind);
  if (kind === "placement_candidate") {
    const name = rowText(candidate.displayName);
    parts.push(name === undefined ? "空位" : `空位·可放${name}`);
  } else if (kind === "empty_pedestal") parts.push("空基座·可放");
  else if (kind === "breakable_container") parts.push("可打开");
  const rotation = candidate.rotation;
  if (typeof rotation === "number") parts.push(`朝${String(rotation)}`);
  return joinRowStateWords(parts);
}

/** What eating it restores: `edibility` is the number the engine adds to energy, and a negative one costs energy. */
function foodTargetSuffix(candidate: Record<string, unknown>): string {
  const edibility = candidate.edibility;
  return typeof edibility === "number" ? ` 回复${String(edibility)}` : "";
}

/** How many of a picked-up thing are in the stack: a forageable comes in ones and twos and a chunk carries the stack it
 * was dropped as, and the count decides whether it is worth a trip back. */
function pickupStackSuffix(candidate: Record<string, unknown>): string {
  const stack = candidate.stack;
  return typeof stack === "number" && stack > 1 ? ` ×${String(stack)}` : "";
}

const ROW_FAMILY_SUFFIXES: Readonly<Record<string, (row: Record<string, unknown>) => string>> = Object.freeze({
  doorTargets: doorEntrySuffix,
  otherFarmers: otherFarmerSuffix,
  machineTargets: machineTargetSuffix,
  chests: chestSuffix,
  signTargets: signTargetSuffix,
  siloTargets: siloSuffix,
  fenceGateTargets: openStateSuffix,
  animalDoorTargets: openStateSuffix,
  cropTargets: cropTargetSuffix,
  hoeDirtTargets: hoeDirtSuffix,
  crabPotTargets: crabPotSuffix,
  treeChopSourceTargets: treeChopSuffix,
  farmBuildingTargets: farmBuildingSuffix,
  petTargets: petTargetSuffix,
  npcRelationshipTargets: npcRelationshipSuffix,
  grassTargets: grassTargetSuffix,
  debrisTargets: debrisTargetSuffix,
  worldObjectTargets: worldObjectTargetSuffix,
  foodTargets: foodTargetSuffix,
  itemTargets: pickupStackSuffix,
});

/**
 * What THIS DELIVERY already knows about the target rows, and how old the reading is.
 *
 * The two halves of the freshness question for a row list, kept beside each other because a renderer that took one
 * without the other could print a row with neither a source nor an age. `gone` is the set `fact-brief.ts`
 * (`provedGoneTargets`) derives from the delivery's receipts; `ageTurns` is the reading's own age, the same number the
 * block's first line states.
 */
export type TargetFreshness = Readonly<{
  /**
   * Rows a receipt in THIS delivery proved are no longer what the reading says they are, by the id the row is addressed
   * by: its own opaque id, or - for a row that carries no identity field at all - its tile (`rowTargetId`).
   *
   * <p>
   * WHY A ROW NEEDS ITS OWN PROOF. A row is an opaque id the caller copies into an action (`expectedTargetId`), and the
   * reading it comes from is not the world. Measured `round78` (2026-11-19, the mine window): six `break_rock` receipts
   * broke six stones while the reading she held was `revision 108`, so the block printed all eight rows - every broken one
   * among them - directly under an `<execution-result>` that named those same stones as broken, and the next plan pointed
   * four steps at stone that was already gone (`provedGoneTargets` in `fact-brief.ts` carries the full reading).
   * </p>
   *
   * <p>
   * A TILLED TILE IS THE SECOND SHAPE, and it is why the tile can be the id. Measured `round80`: a `soilTiles` reading
   * taken before the Hoe went in still said `hoeDirt: false` about tiles the same delivery's receipts had just tilled, so
   * the line offered ground that no longer needs work and `till_soil` answered `soil_already_tilled` 54 times in eighteen
   * minutes. No row family is named here: the row's own shape decides which id it answers to.
   * </p>
   *
   * <p>
   * THE SET IS IDS AND NOTHING ELSE. The proof, and the action that produced it, are the receipt's own statements; a row
   * list that also spelled the action gave one fact two vocabularies, and the copy in a sentence is the one a run learned
   * to answer with.
   * </p>
   */
  gone: ReadonlySet<string>;
  /**
   * Tiles a node of a programme STILL IN FLIGHT addressed, as `x:y`: work already queued, so work a plan must not ask for
   * again.
   *
   * <p>
   * THE THIRD QUESTION ABOUT A ROW LIST, and the reason it is its own member beside `gone`. `gone` is a PROOF - a receipt
   * in this delivery took the row out of the world. This is a QUEUE: nothing has happened yet, the row is still exactly as
   * the reading describes it, and it is still not offerable because the next plan would be a second plan for the same work.
   * Merging the two would let a queue read as a proof, which is the one thing an id set must never do.
   * </p>
   *
   * <p>
   * A TILE IS A WEAKER IDENTITY THAN AN ID (`rowTargetId`): two families can publish a row at one tile, and a row is
   * subtracted on its tile alone. Weaker is the safe direction - a row not offered cannot be worked twice - and the weaker
   * identity is the only one available, because the journal publishes a node's tile (`BodyProgramNodeStatus.x`/`y`) and no
   * node's opaque target id.
   * </p>
   */
  inFlight: ReadonlySet<string>;
  /** How many delivered turns ago this reading arrived: `0` is the turn it arrived in. */
  ageTurns: number;
}>;

/** No delivery to trust: every published row stands, and the age is the caller's own. */
export const NO_TARGET_FRESHNESS: TargetFreshness = Object.freeze({
  gone: new Set<string>(),
  inFlight: new Set<string>(),
  ageTurns: 0,
});

/** One family the snapshot published, as the state line prints it. */
export type NearbyTargetFamily = Readonly<{
  /** The wire key the rows came from, so a reader can check the label against it. */
  family: string;
  label: string;
  /** The nearest tile by Chebyshev distance from her own, or `undefined` for a family with no readable tile. */
  nearest: Readonly<{ x: number; y: number; distance: number }> | undefined;
  /** How many rows the family published. */
  total: number;
  /**
   * How many rows this line did not name: the cap, plus any row that carried no coordinate, plus - for a family the Mod
   * publishes for a whole location - the rows past the envelope this line applies (`FAMILY_LOCAL_BOUNDS`). Those last
   * ones are counted separately on the sentence itself, because "too far" and "past the cap" are two different reasons
   * for the same silence. A row a receipt in THIS delivery proved out of the world is NOT counted here - it is counted by
   * the line's own proof sentence, so the cap's omission and the world's change cannot be read as one number.
   */
  omitted: number;
  /**
   * The sentence this line prints for the family, or `undefined` for a family the Mod published as empty (which prints
   * on the "nothing here" line instead). A family with rows ALWAYS renders something, even when not one row could be
   * placed: a family that printed nothing while `total` read 1 is a row that vanished.
   */
  rendered: string | undefined;
}>;

/**
 * Every target family the snapshot published, nearest first, with what the caps cost it.
 *
 * ORDER: Chebyshev distance from her tile, then x, then y. Three keys, not two, because a farm row is a line of tiles
 * at equal distance - without the coordinate tie-break the six named tiles of a row would depend on the wire array's
 * order, and two snapshots of the same field would render two different sentences.
 *
 * ABSENT vs EMPTY: a family the snapshot does not carry is `undefined` here and prints NOTHING - the Mod did not
 * measure it. A family carried as `[]` is published and empty, which is a fact about the world ("nothing ripe here")
 * and prints as such. This is the oldest lesson in this repository and the reason `rendered` is optional rather than `""`.
 *
 * A ROW THAT CARRIES A `kind` PRINTS ITS OWN NAME. A family's label answers "what kind of thing is this row" for a
 * family that is one thing (weeds, dry crops, rocks). A family whose rows carry a `kind` is the wire saying they are
 * NOT one thing - a bed, a table, a rug, a twig - so the label stops one word short of the question she is asking, and
 * the row's own `displayName` is the only place the rest of the answer exists. Measured 2026-11-14 (`round57`): the
 * FarmHouse's furniture arrived with `displayName` 床, 橡木桌, 橡木椅子, 红色木屋地毯, 红砖壁炉 and the block printed
 * 「可交互的物件 (9,8) (6,8) (4,4) (5,4) (8,4)」; she guessed 「大概是床、壁炉之类」 and then spent four turns moving and
 * replacing a piece she could not name. The name is not interpolated blind: a row with no readable `displayName` prints
 * its tile alone, never the word `undefined`.
 *
 * A ROW A RECEIPT PROVED GONE IS NOT PRINTED. `freshness.gone` is this delivery's own proof (see `provedGoneTargets`),
 * and a row it names is subtracted before the cap is applied - because an id the Mod has already answered `_gone` for is
 * an id any plan written from this line would point at a thing that is not there. How many were subtracted is stated on
 * the line itself (`renderTargetFamily`), and WHICH action took them out is stated by that action's own receipt in the
 * same delivery, so the subtraction is a fact rather than a silence and not a second spelling either. A TILLED TILE IS
 * THE SAME RULE ONE STATE OVER: the reading says the ground is bare, the receipt says it is under the Hoe, and the row
 * leaves the line for the one delivery that carries both rather than being offered as work already done.
 *
 * A ROW A QUEUED NODE IS WORKING IS THE SAME RULE BEFORE THE FACT. `freshness.inFlight` is the journal's own statement of
 * the tiles the programmes still in flight addressed (`InFlightProgramme.unsettledTiles`), and a row standing on one of them
 * is subtracted before the cap - because the next plan is composed exactly while that work is queued, and a snapshot that
 * still offers its tiles is an invitation to plan it twice. Tile, not target id: see `TargetFreshness.inFlight`.
 *
 * A FAMILY WHOSE ROWS IT CANNOT PLACE STILL PRINTS. The tile is read through `ROW_TILE_FIELD_PAIRS`, so a `doorTargets`
 * row is placed at its `sourceX`/`sourceY` exactly as an `animalDoorTargets` row is placed at its `x`/`y` - `round62`'s
 * falsifier: 畜舍门 (70,13) printed, and the FarmHouse door did not. The families that carry no tile at all -
 * `craftingRecipeTargets`, `shopTargets`, `wearableTargets`, `dailyQuestTargets` and their kin - still get a sentence
 * naming how many rows the line could not place, because the previous shape returned `rendered: undefined` for a family
 * with six rows, and `composeNearbyTargets` prints only the families with a sentence and the families with `total === 0`:
 * so those rows were on neither line and said nothing. A row this line cannot place is an OMISSION, and an omission is
 * counted.
 */
function worldObjectDisplayTier(row: PlacedRow): number {
  if (
    row.kind === "placed_furniture" ||
    row.kind === "furniture" ||
    row.kind === "empty_pedestal" ||
    row.kind === "breakable_container"
  ) {
    return 0;
  }
  return row.kind === "placement_candidate" ? 2 : 1;
}

export function nearbyTargetFamilies(
  snapshot: Snapshot,
  freshness: TargetFreshness = NO_TARGET_FRESHNESS,
): readonly NearbyTargetFamily[] {
  const actor = snapshot.tile;
  const readable = Number.isFinite(actor?.x) && Number.isFinite(actor?.y);
  const families: NearbyTargetFamily[] = [];
  for (const [family, label] of Object.entries(TARGET_FAMILY_LABELS)) {
    const value = (snapshot as unknown as Record<string, unknown>)[family];
    if (!Array.isArray(value)) continue;
    const { standing, removed, inFlight } = splitFreshRows(value, freshness.gone, freshness.inFlight);
    const tiles = placedTargetTiles(standing, ROW_STATE_FIELDS[family], ROW_KIND_WORDS[family], family);
    const distance = (tile: PlacedRow): number => (readable ? footprintDistance(actor, tile) : 0);
    tiles.sort((left, right) => {
      if (family === "worldObjectTargets") {
        const tierDelta = worldObjectDisplayTier(left) - worldObjectDisplayTier(right);
        if (tierDelta !== 0) return tierDelta;
      }
      return distance(left) - distance(right) || left.x - right.x || left.y - right.y;
    });
    // THE MOD'S OWN ENVELOPE, where the family does not have one of its own: a row past it is a place she cannot see
    // from here, counted on the line rather than printed as if it were beside her.
    const bounds = FAMILY_LOCAL_BOUNDS[family];
    const radius = bounds?.radius?.(snapshot);
    const local = radius === undefined ? tiles : tiles.filter((tile) => distance(tile) <= radius);
    const distant = tiles.length - local.length;
    const shown = selectDistinctShownRows(local, MAX_TARGET_TILES_SHOWN);
    const omitted = standing.length - shown.length - distant;
    const nearest = shown[0] === undefined ? undefined : { x: shown[0].x, y: shown[0].y, distance: distance(shown[0]) };
    const proved: TargetLineProof = Object.freeze({ removed, inFlight, ageTurns: freshness.ageTurns });
    // AN ENVELOPE IS NOT ONLY A RADIUS. `otherFarmers` publishes a WITHHELD count and no radius of its own, and gating the
    // envelope on the radius alone dropped that count: a family with no row and one withheld farmer then reached the
    // "这一带没有" line as if nobody were there. The envelope exists whenever the family declares anything about what its own
    // window left out, and its radius-only fields stay `undefined`/`0` for a family that has none.
    const envelope: LocalEnvelope | undefined =
      bounds === undefined
        ? undefined
        : Object.freeze({
            ...(radius === undefined ? {} : { radius }),
            distant,
            standing: standing.length,
            unpublished: bounds.unpublished(snapshot),
          });
    families.push(
      Object.freeze({
        family,
        label,
        nearest,
        total: value.length,
        omitted,
        rendered: renderTargetFamily(label, value.length, shown, omitted, proved, envelope),
      }),
    );
  }
  return Object.freeze(families);
}

/**
 * Pick up to `limit` nearest entries while avoiding spending multiple display slots on identical `(x, y, kindWord, name)` rows
 * (e.g. `seedTargets` emitting one row per held seed stack on the same tilled tile).
 */
function selectDistinctShownRows(rows: readonly PlacedRow[], limit: number): readonly PlacedRow[] {
  const shown: PlacedRow[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    const key = `${String(row.x)},${String(row.y)},${row.kindWord},${row.name ?? ""}`;
    if (seen.has(key)) continue;
    seen.add(key);
    shown.push(row);
    if (shown.length >= limit) break;
  }
  return Object.freeze(shown);
}

/** One row this line can place, in the shape `renderTargetFamily` prints. */
type PlacedRow = RenderableRow &
  Readonly<{
    block: TargetBlock | undefined;
    /** The wire's own `kind`, which is what tells one family's subjects apart (`farmBuildingTargets`). */
    kind: string;
    /** The word this family prints for the row's `kind` (`ROW_KIND_WORDS`), or `""` for the ordinary row. */
    kindWord: string;
  }>;

/**
 * The fields `renderTargetFamily` reads from one row, whatever composed it: a family row of the observation, or a tile a
 * selection read (`SelectedRow`).
 *
 * The two come from different readings and are printed by one sentence, so the sentence names only what it reads.
 */
type RenderableRow = Readonly<{
  x: number;
  y: number;
  name: string | undefined;
  surface: string;
  state: string;
  /** Where a structure's door is and which rows in front of it are its own (`buildingSceneSuffix`), or `""`. */
  scene: string;
  /**
   * The facts about a PERSON standing on the row's tile, as `ROW_FAMILY_SUFFIXES` prints them - who they are, which way
   * they look, what they hold, what they are doing - or `""` for every family whose rows are not people. A selection
   * read's rows carry no such fact and leave it undefined.
   */
  person?: string | undefined;
  window: string;
  w: number;
  h: number;
  block?: TargetBlock | undefined;
  kindWord?: string;
}>;

/**
 * How far a row is from her, measured on its FOOTPRINT - the extent it occupies, not its left-top corner.
 *
 * A `7×6` greenhouse whose origin corner is eight tiles away reaches to three tiles away, and a `2×3` bed's nearest tile
 * is what a plan has to walk to. The origin is a storage detail of the wire (`x`/`y` "is its LEFT-TOP origin",
 * `protocol.ts:1351`); the distance a reader cares about is to the space the thing stands on. A one-tile row measures as
 * it always did.
 *
 * Chebyshev, like every other distance in this file: the game's own reach is a square, not a circle.
 */
export function footprintDistance(
  actor: Readonly<{ x: number; y: number }>,
  row: Readonly<{ x: number; y: number; w: number; h: number }>,
): number {
  const lowX = Math.min(row.x, row.x + row.w - 1);
  const highX = Math.max(row.x, row.x + row.w - 1);
  const lowY = Math.min(row.y, row.y + row.h - 1);
  const highY = Math.max(row.y, row.y + row.h - 1);
  return Math.max(lowX - actor.x, actor.x - highX, lowY - actor.y, actor.y - highY);
}

/**
 * WHERE A STRUCTURE'S DOOR IS, AND WHICH OF THE ROWS IN FRONT OF IT ARE ITS OWN - printed after the row's tile and state,
 * as ` 门 (28,15) 脚前石阶 27,16 到 29,17`, ` 没有门`, or `""` for every row that is not a standing structure.
 *
 * <p>
 * THE ROW ANSWERS IT NOW, and it used to be guessed. A building's door was joined out of `doorTargets` - a door row
 * standing inside the footprint was read as that building's entrance - because the family published no door of its own.
 * Measured `round98`: the ruined greenhouse's door at `28,15` is a tile the engine answers
 * (`Building.getPointForHumanDoor()`), the door list was whole, and the line printed `温室 (25,10 到 31,15) 没有门` about
 * a building whose doorway she was standing beside. The wire carries `humanDoor` now, so the join is gone: one fact, one
 * spelling, and no list-completeness heuristic standing in for the engine's own answer.
 * </p>
 *
 * <p>
 * ABSENT IS "THE MOD'S OWN `BuildingContactOf` ANSWERED NO DOOR" - a `build_site`, whose structure does not exist yet,
 * and a standing building whose `Data/Buildings` entry the Mod could not read (`GetData()` null) or that declares a
 * negative offset. The family is published by the same Mod as this line (the pair ships together, exactly as `w`/`h`
 * assume) and the Mod omits null members, so a second spelling would only ask a reader to tell two identical things
 * apart. A building type that declares NO human door at all is not this case: the engine answers its own origin corner
 * (`humanDoor` is a `NetPoint` that starts at `0,0`) and `Building.isActionableTile` acts on exactly that tile
 * (Building.cs:1088), which is why the answer is published verbatim rather than second-guessed here.
 * </p>
 *
 * <p>
 * THE PORCH IS PRINTED AS AN EXTENT, NOT AS A FAMILY. `ownTiles` is the list of rows OUTSIDE the footprint that the
 * structure's own tile data answers for - the stone doorstep that read as `Diggable` farm soil to every producer that
 * asked the map, which is how a cauliflower came to grow in a doorway. A reader needs the REGION ("is the ground I am
 * standing on the building's, or the field's"), so a set that fills its own rectangle prints as `27,16 到 29,17`, the
 * same `到` idiom `footprintSuffix` uses one layer up. A set that does not fill it prints its tile count beside the
 * corners rather than implying the rectangle, and the Mod's own cap prints as `另有 N 格没列` for the same reason every
 * bounded list on this line does.
 * </p>
 */
function buildingSceneSuffix(candidate: Record<string, unknown>): string {
  if (candidate.kind !== "built") return "";
  const door = tilePair(candidate.humanDoor);
  const entrance = door === undefined ? " 没有门" : ` 门 (${String(door.x)},${String(door.y)})`;
  return `${entrance}${ownTileExtentSuffix(candidate.ownTiles, candidate.ownTilesOmitted)}`;
}

/** One `{x, y}` a row carries, or `undefined` when either half is missing - a half-pair places nothing. */
function tilePair(value: unknown): { x: number; y: number } | undefined {
  if (value === null || typeof value !== "object") return undefined;
  const candidate = value as Record<string, unknown>;
  const x = candidate.x;
  const y = candidate.y;
  if (typeof x !== "number" || typeof y !== "number" || !Number.isFinite(x) || !Number.isFinite(y)) return undefined;
  return { x, y };
}

/**
 * The region the structure's own rows cover: `脚前石阶 27,16 到 29,17`, with the tile count when the set does not fill
 * that rectangle and the Mod's omitted count when its cap left rows out.
 */
function ownTileExtentSuffix(value: unknown, omittedValue: unknown): string {
  if (!Array.isArray(value)) return "";
  let lowX = Number.POSITIVE_INFINITY;
  let lowY = Number.POSITIVE_INFINITY;
  let highX = Number.NEGATIVE_INFINITY;
  let highY = Number.NEGATIVE_INFINITY;
  let count = 0;
  for (const entry of value) {
    const tile = tilePair(entry);
    if (tile === undefined) continue;
    count += 1;
    lowX = Math.min(lowX, tile.x);
    lowY = Math.min(lowY, tile.y);
    highX = Math.max(highX, tile.x);
    highY = Math.max(highY, tile.y);
  }
  if (count === 0) return "";
  const extent =
    lowX === highX && lowY === highY
      ? `${String(lowX)},${String(lowY)}`
      : `${String(lowX)},${String(lowY)} 到 ${String(highX)},${String(highY)}`;
  const whole = count === (highX - lowX + 1) * (highY - lowY + 1);
  const counted = whole ? "" : `（${String(count)} 格）`;
  const omitted =
    typeof omittedValue === "number" && Number.isSafeInteger(omittedValue) && omittedValue > 0 ? omittedValue : 0;
  return ` 脚前石阶 ${extent}${counted}${omitted > 0 ? `（另有 ${String(omitted)} 格没列）` : ""}`;
}

/**
 * One family's published rows, split by what this delivery proved about them and what a plan has already queued.
 *
 * `standing` keeps the wire's order, which the cap's sort then re-ranks; `removed` and `inFlight` are the two numbers the
 * line's own sentence is composed from, so the arithmetic and the sentence cannot disagree about how many rows left.
 *
 * TWO QUESTIONS, TWO TESTS, and `gone` is asked first: a row a receipt took out of the world is gone whatever a queue
 * says about its tile, and counting it as queued would credit a plan with work that no longer exists.
 */
function splitFreshRows(
  value: readonly unknown[],
  gone: ReadonlySet<string>,
  inFlight: ReadonlySet<string>,
): Readonly<{ standing: readonly unknown[]; removed: number; inFlight: number }> {
  const standing: unknown[] = [];
  let removed = 0;
  let inFlightCount = 0;
  for (const row of value) {
    const id = rowTargetId(row);
    if (id !== undefined && gone.has(id)) {
      removed += 1;
      continue;
    }
    const tile = row === null || typeof row !== "object" ? undefined : rowTile(row as Record<string, unknown>);
    if (tile !== undefined && inFlight.has(`${String(tile.x)}:${String(tile.y)}`)) {
      inFlightCount += 1;
      continue;
    }
    standing.push(row);
  }
  return { standing, removed, inFlight: inFlightCount };
}

/**
 * The opaque id a row is addressed by, or `undefined` for a row that carries none.
 *
 * `targetId` is the wire's name for it in every family but `chests` (which names its container `chestId`) and the four
 * families the plan surface calls unidentified - and those rows are exactly the ones no receipt can be matched to, which
 * is why the absence is `undefined` here rather than a guess.
 *
 * A ROW WITH NO IDENTITY AT ALL IS ADDRESSED BY ITS TILE (`soilTiles`, in the Mod's own `62:19` spelling). Some rows
 * carry nothing but a place and a state, and then the place IS the address: `till_soil`'s receipt says it moved the tile
 * `62:19`, and the row standing there carries no `targetId` to match it with. Excluding every row that names an identity
 * field (`targetId`, `chestId`, `cropId`, ...) keeps this fallback off the families whose receipts name rows, so one id
 * vocabulary is never matched against another. What is left is a row of bare ground or a bare site, and a tile one of
 * those stands on cannot be tilled - the Mod refuses `till_soil` there, so no `soil_tilled` receipt can name it.
 */
function rowTargetId(row: unknown): string | undefined {
  if (row === null || typeof row !== "object") return undefined;
  const candidate = row as Record<string, unknown>;
  const id = candidate.targetId;
  if (typeof id === "string" && id !== "") return id;
  return rowTileId(candidate);
}

/** A row field that names the row: `targetId`, `chestId`, `ownerId`. A row carrying one is addressed by that, not by its tile. */
const ROW_IDENTITY_FIELD = /Id$/u;

/** The tile a row with no identity field anywhere is addressed by, spelled as the Mod's own receipts spell it (`62:19`). */
function rowTileId(candidate: Record<string, unknown>): string | undefined {
  if (Object.keys(candidate).some((field) => ROW_IDENTITY_FIELD.test(field))) return undefined;
  const tile = rowTile(candidate);
  return tile === undefined ? undefined : `${String(tile.x)}:${String(tile.y)}`;
}

/**
 * The rows of one family this line can PLACE, in wire order, each with the name and state it prints.
 *
 * A row with no readable tile is left out here and counted by the caller as an omission, so the two facts the line
 * reports - what it named and what it could not - come from one reading of the array.
 */
function placedTargetTiles(
  value: readonly unknown[],
  state: Readonly<{ field: string; label: string }> | undefined,
  kindWords: Readonly<Record<string, string>> | undefined = undefined,
  family: string | undefined = undefined,
): PlacedRow[] {
  const suffix = family === undefined ? undefined : ROW_FAMILY_SUFFIXES[family];
  const tiles: PlacedRow[] = [];
  for (const row of value) {
    if (row === null || typeof row !== "object") continue;
    const candidate = row as Record<string, unknown>;
    const tile = rowTile(candidate);
    if (tile === undefined) continue;
    tiles.push({
      x: tile.x,
      y: tile.y,
      name: rowDisplayName(candidate, family),
      surface: surfaceSuffix(candidate),
      state: state === undefined ? "" : stateSuffix(state, candidate[state.field]),
      scene: buildingSceneSuffix(candidate),
      window: declaredWindowSuffix(candidate),
      person: suffix === undefined ? "" : suffix(candidate),
      w: extentSide(candidate.w),
      h: extentSide(candidate.h),
      block: rowBlock(candidate),
      kind: typeof candidate.kind === "string" ? candidate.kind : "",
      kindWord: kindWordOf(kindWords, candidate.kind),
    });
  }
  return tiles;
}

/** The word one family prints for a row's `kind`, or `""` for the ordinary row of a family whose rows are one thing. */
function kindWordOf(kindWords: Readonly<Record<string, string>> | undefined, kind: unknown): string {
  if (kindWords === undefined || typeof kind !== "string") return "";
  return kindWords[kind] ?? "";
}

/** The connected strip one row belongs to, when the row publishes one and it is more than the row's own tile. */
type TargetBlock = Readonly<{ x: number; y: number; w: number; h: number }>;

/**
 * The strip a row belongs to, read from the row's own `blockX`/`blockY`/`blockW`/`blockH` - the family-neutral spelling,
 * so a second family that publishes a connected region joins this line without an entry anywhere.
 *
 * A 1x1 box is the row's own tile and prints nothing: the bare coordinate already said it, and repeating it beside every
 * isolated tile would spend the line's bytes on the common case. A row that carries the pair unreadably is silence rather
 * than a guessed box - the same rule `stateSuffix` follows.
 */
function rowBlock(candidate: Record<string, unknown>): TargetBlock | undefined {
  const x = candidate.blockX;
  const y = candidate.blockY;
  const w = candidate.blockW;
  const h = candidate.blockH;
  if (
    !(
      typeof x === "number" &&
      typeof y === "number" &&
      Number.isFinite(x) &&
      Number.isFinite(y) &&
      typeof w === "number" &&
      typeof h === "number" &&
      Number.isSafeInteger(w) &&
      Number.isSafeInteger(h) &&
      w >= 1 &&
      h >= 1
    )
  )
    return undefined;
  return w * h === 1 ? undefined : Object.freeze({ x, y, w, h });
}

/** The row's own name, for a family whose rows are not one thing; `undefined` rather than the word `undefined`. */
function rowDisplayName(candidate: Record<string, unknown>, family?: string): string | undefined {
  const allowsNamedRow =
    typeof candidate.kind === "string" || (family !== undefined && NAMED_ENTITY_ROW_FAMILIES.has(family));
  if (!allowsNamedRow || typeof candidate.displayName !== "string") return undefined;
  const trimmed = candidate.displayName.trim();
  if (trimmed.length === 0) return undefined;
  const familyLabel = family === undefined ? undefined : TARGET_FAMILY_LABELS[family];
  const named = family === "chests" ? chestDisplayName(candidate) : trimmed;
  if (named === undefined || named.length === 0) return undefined;
  if (familyLabel !== undefined && named === familyLabel) return undefined;
  const chestCount =
    family === "chests" && Array.isArray(candidate.items) && candidate.items.length > 0
      ? `(${String(candidate.items.length)}件)`
      : "";
  return boundedName(`${named}${chestCount}`);
}

/**
 * What ONE LINE's receipts proved about that line's own rows, and how old the rows that are left are.
 *
 * Separate from `TargetFreshness` because it is a different fact: the delivery proves ids out of the world for every
 * family at once, and each family's sentence states only its own share of that.
 */
type TargetLineProof = Readonly<{ removed: number; inFlight: number; ageTurns: number }>;

/**
 * THE PROVENANCE CLAIM A COUNT CARRIES WHEN A RECEIPT IN THIS DELIVERY RE-COUNTED IT, in words.
 *
 * <p>
 * One constant, two lines read it: `fact-brief.ts`'s pack and seed counts and this module's target rows. It exists because
 * the claim belongs in a sentence and the ACTION ID does not: `<world-state>` used to print `5 份 防风草种子 (O)472 [槽 2]
 * （plant_seed 之后数的）`, and a run taught by that line reads ids and slot markers aloud, which is what the prompt floor
 * would have had to forbid - a second spelling of a rule this input can keep by itself.
 * </p>
 *
 * <p>
 * WHAT IT STILL SAYS, and what it no longer names. The claim's job is that a number is a statement about a MOMENT rather
 * than about the reading, which is the defect (`round75`: `种子: 2` for fourteen turns while the deliveries it arrived in
 * carried `inventory_after=0`). The action that took the count is not lost by this: the receipt that proves it is printed
 * by `receiptLine` in the same delivery, with its own `actionId` and its own evidence.
 * </p>
 */
export const COUNTED_AFTER_THE_STEP = "刚做完那一步之后数的";

/** Nothing proved and nothing aged: the sentence a caller with no delivery (the Chat surface's own reader) gets. */
const NOTHING_PROVED: TargetLineProof = Object.freeze({ removed: 0, inFlight: 0, ageTurns: 0 });

/**
 * The sentence one family prints, or `undefined` for a family the Mod published as empty.
 *
 * Three shapes and no more: empty is silent (it belongs to the "nothing here" line), rows that could not be placed
 * say so and how many, and rows that were placed name the cap's cost. `omitted` counts both, which is why it is
 * passed in rather than derived from `shown`.
 *
 * AND THE LINE SAYS HOW FRESH ITS ROWS ARE (`proved`). A row list is a set of ids rather than a count, and an id a
 * receipt in this delivery already took out of the world is an id a plan would point at nothing. So the two things that
 * can be true of a row list are said on the line itself - which action removed the rows that are gone, and how many turns
 * old the rest are - because the block's own age sentence is about "the world" and cannot be read as applying to one
 * family of twelve. `round78` is the falsifier: eight stones printed under a receipt block naming six of them broken,
 * and nothing on the line said the two disagreed.
 */
function renderTargetFamily(
  label: string,
  total: number,
  shown: readonly RenderableRow[],
  omitted: number,
  proved: TargetLineProof = NOTHING_PROVED,
  local?: LocalEnvelope,
): string | undefined {
  // AN EMPTY FAMILY THAT WITHHELD A SUBJECT IS NOT "NOTHING HERE". The Mod published no row and counted the ones its own
  // window left out, and dropping that count onto the "这一带没有" line would say nobody is there about a session with
  // another human across the farm - the false-zero shape `待浇水作物: 0` was.
  if (total === 0)
    return local === undefined || local.unpublished < 1 ? undefined : `${label} 这一带没有${withheldTail(local)}`;
  const standing = total - proved.removed - proved.inFlight;
  if (proved.removed >= total) return `${label} 全部 ${String(proved.removed)} 格已不在（${COUNTED_AFTER_THE_STEP}）`;
  if (shown.length === 0 && local !== undefined && local.distant > 0 && local.distant >= standing)
    return `${label} 都不在 ${String(local.radius)} 格内（${String(local.distant)} 处没列）${withheldTail(local)}`;
  if (shown.length === 0)
    return `${label} 其余 ${String(standing)} 格未列出（这些行没有坐标）${targetLineFreshness(proved)}`;
  const tiles = shown.map((tile) => {
    const head = `${tile.name === undefined ? "" : `${tile.name} `}(${tile.kindWord === undefined || tile.kindWord === "" ? "" : `${tile.kindWord} `}${tile.x},${tile.y}${footprintSuffix(tile)})`;
    const suffix = `${tile.person ?? ""}${tile.surface}${tile.state}${tile.scene}${tile.window}`.trim();
    return formatObservedEntry(head, suffix === "" ? [] : [suffix]);
  });
  const tail = `${blockSuffix(shown)}${omitted > 0 ? ` 其余 ${String(omitted)} 格未列出` : ""}${localTail(local)}${targetLineFreshness(proved)}`;
  return renderCategoryGroup(label, tiles, tail);
}

/**
 * What the local envelope cost the line: the rows it cut, and the radius that cut them.
 *
 * A family the Mod publishes for a whole location is printed here, so the rows past the envelope leave the line the way
 * the cap's rows do - counted, by name, and never silently.
 */
type LocalEnvelope = Readonly<{ radius?: number; distant: number; standing: number; unpublished: number }>;

function localTail(local: LocalEnvelope | undefined): string {
  return `${cutTail(local)}${withheldTail(local)}`;
}

/** The rows the family's own envelope left out: the ones that stand on this map, past the radius. */
function cutTail(local: LocalEnvelope | undefined): string {
  if (local === undefined || local.radius === undefined || local.distant < 1) return "";
  return `（另有 ${String(local.distant)} 处在 ${String(local.radius)} 格外没列）`;
}

/** The rows the MOD never sent: a family at its cap is a bounded list, and a bounded list says so. */
function withheldTail(local: LocalEnvelope | undefined): string {
  if (local === undefined || local.unpublished < 1) return "";
  return `（Mod 那边还有 ${String(local.unpublished)} 处没发出来）`;
}

/**
 * The strips the named rows belong to, said ONCE per distinct box rather than beside every row of it.
 *
 * This is the fact the row list could not state: `soilTiles` publishes tiles, and a task asks for a rectangle - measured
 * `round92`, one sixty-tile strip was planted 34 times over an 18x10 scatter because the only shape on the line was the
 * list's own extent. The box is the Mod's measurement of the connected ground (`blockW`/`blockH`), never this line's
 * inference, and it prints only for a box bigger than a tile, so the common single-tile row keeps the coordinate it
 * always had.
 */
function blockSuffix(shown: readonly { block?: TargetBlock | undefined }[]): string {
  const blocks = new Map<string, TargetBlock>();
  for (const tile of shown) {
    if (tile.block === undefined) continue;
    const key = `${String(tile.block.x)}:${String(tile.block.y)}:${String(tile.block.w)}:${String(tile.block.h)}`;
    if (!blocks.has(key)) blocks.set(key, tile.block);
  }
  if (blocks.size === 0) return "";
  const printed = [...blocks.values()]
    .slice(0, MAX_TARGET_BLOCKS_SHOWN)
    .map((block) => `${String(block.w)}×${String(block.h)}@(${String(block.x)},${String(block.y)})`);
  return ` 块 ${printed.join(" ")}`;
}

/**
 * The tail a row list carries: which action proved rows out of the world, and how old the rows that are left are.
 *
 * The wording is the seeds line's own (`COUNTED_AFTER_THE_STEP`) rather than a second sentence saying the same thing - a
 * row list that replaced the reading's own says the receipt replaced it, in the same words - and the age is stated once,
 * for the line, only when a receipt did not account for every row on it.
 */
function targetLineFreshness(proved: TargetLineProof): string {
  const source = proved.removed < 1 ? "" : `（${COUNTED_AFTER_THE_STEP}，少了 ${String(proved.removed)} 格）`;
  if (proved.ageTurns < 1) return source;
  const aged =
    proved.removed > 0 ? `（其余是 ${String(proved.ageTurns)} 轮前数的）` : `（${String(proved.ageTurns)} 轮前数的）`;
  return `${source}${aged}`;
}

/**
 * The tile a row stands on, through the first spelling of `ROW_TILE_FIELD_PAIRS` the row carries whole.
 *
 * `undefined` is a row this line cannot place, and the caller counts it rather than dropping it: a row with no readable
 * pair says the Mod published a subject whose place this renderer cannot name, which is a fact about the line and not
 * an absence of the subject.
 */
function rowTile(row: Record<string, unknown>): { x: number; y: number } | undefined {
  for (const [xField, yField] of ROW_TILE_FIELD_PAIRS) {
    const x = row[xField];
    const y = row[yField];
    if (typeof x === "number" && typeof y === "number" && Number.isFinite(x) && Number.isFinite(y)) return { x, y };
  }
  return undefined;
}

/**
 * The state one row prints after its tile: `` ` 色 119,191,255` ``, `` ` 已锄 true` ``, or `""` when the row carries
 * nothing to read.
 *
 * A value the wire published as an empty string, a missing member, or a non-scalar is SILENCE rather than the word
 * `undefined` - the same rule the row's own `displayName` follows, and the reason a family that declares a state field
 * does not become unreadable when one row of it is short.
 *
 * A BOOLEAN PRINTS ITS OWN VALUE, and the branch is here rather than inside the family that needed it: the value IS the
 * state (`hoeDirt: true` says the tile is under the Hoe) and translating it into a word of its own would be a second
 * spelling of one boolean. The LABEL is what carries the meaning, which is why `ROW_STATE_FIELDS` names the state the
 * field holds rather than the decision that state happens to allow.
 */
function stateSuffix(state: Readonly<{ field: string; label: string }>, value: unknown): string {
  if (typeof value === "boolean") return value ? ` ${state.label}` : "";
  if (typeof value === "number" && Number.isFinite(value)) return ` ${state.label} ${String(value)}`;
  if (typeof value === "string" && value.trim().length > 0) return ` ${state.label} ${value.trim()}`;
  return "";
}

/**
 * The ground a row stands on, printed between its tile and its state: ` 石地(温室)`, ` 土地`, ` not_measured:29,17:off_map`.
 *
 * <p>
 * THE SURFACE COMES FIRST because it is the fact that decides. A `soilTiles` row on the greenhouse's stone doorstep and
 * one in the field were the same row to a reader who only saw `已锄 true`, which is how a cauliflower grew in a doorway
 * (measured `round98`): the tile was `HoeDirt` because a fixture had put it there, and the ground under it was a
 * doorstep. The building that owns the tile prints in parentheses, because "which building's porch" is the next question
 * the answer raises - and it is the building's own tile data that answered, not a rectangle this file guessed.
 * </p>
 *
 * <p>
 * A ROW THAT CARRIES NO SURFACE PRINTS NOTHING, and an unknown word prints VERBATIM: the field is younger than the wire,
 * so a Mod older than it has no answer to give, and inventing `土地` for that absence is the same lie a defaulted tile
 * was. The words are Chinese through `SURFACE_LABELS`; anything it has not met is the Mod's own spelling of
 * a fact, which is worth more than silence.
 * </p>
 */
function surfaceSuffix(candidate: Record<string, unknown>): string {
  const surface = candidate.surface;
  if (typeof surface !== "string" || surface.trim().length === 0) return "";
  const word = surface.trim();
  const owner = candidate.surfaceOwner;
  const named =
    typeof owner === "string" && owner.trim().length > 0 ? `(${LOCATION_NAMES_ZH[owner.trim()] ?? owner.trim()})` : "";
  return ` ${SURFACE_LABELS[word] ?? word}${named}`;
}

/**
 * The trading window one row declares, in the game's own clock - or the row's own not-measured reason, or nothing.
 *
 * <p>
 * WHY THIS IS FAMILY-NEUTRAL. Two families publish it and they are the same fact about two subjects: `doorTargets`
 * states the hours the MAP declares on a doorway (`LockedDoorWarp`'s two numbers) and `shopTargets` states the hours
 * the counter's owner entry declares (`TIME` in `Data/Shops`). Measured round96: a companion walked to Pierre's at
 * 08:00 twice, and the 9:00~21:00 sign existed only inside the `door_gate_refused` receipt - the hour arrived after
 * the walk, which is the same as not at all. So the pair is read here, off the wire's own `opensAt`/`closesAt`, and
 * not through a per-family table: a third family that publishes a window joins this line by publishing it.
 * </p>
 *
 * <p>
 * A PARTIAL WINDOW PRINTS NOTHING. One end alone is a number no reader can compare, so the pair is required whole - the
 * same rule the wire validator applies - and the row falls back to its `hoursUnknown` reason, which is printed
 * VERBATIM rather than translated: it is the Mod's own word for why the hour is missing, and inventing a sentence for
 * each reason here would be a second spelling of a vocabulary this file does not own.
 * </p>
 *
 * <p>
 * The clock is `formatGameClock`'s 24h reading with its time-of-day band stripped, which is the idiom `fact-brief.ts`
 * already uses for the game clock on this same line: `09:00–21:00` is the sign the door would show, so she can compare
 * it against the `时间` fact without converting anything.
 * </p>
 */
function declaredWindowSuffix(row: Readonly<Record<string, unknown>>): string {
  const opens = row.opensAt;
  const closes = row.closesAt;
  if (
    typeof opens === "number" &&
    typeof closes === "number" &&
    Number.isSafeInteger(opens) &&
    Number.isSafeInteger(closes)
  ) {
    const from = gameClock(opens);
    const to = gameClock(closes);
    if (from !== "" && to !== "") return ` 营业 ${from}–${to}`;
  }
  const unknown = row.hoursUnknown;
  if (typeof unknown === "string" && unknown.trim().length > 0) return ` 营业时间未测(${unknown.trim()})`;
  return "";
}

/** One 24h clock reading without the time-of-day band: the shape a printed hour takes (`9:00`), or `""` if unreadable. */
function gameClock(minutes: number): string {
  const reading = formatGameClock(minutes, true);
  return reading.replace(/（.*$/u, "");
}

/**
 * The words for WHY a door does not open, keyed by the Mod's own tokens.
 *
 * <p>
 * THE VALUES ARE THE MOD'S, THE WORDS ARE OURS - the rule `SURFACE_LABELS` already follows. A token this build has not
 * met prints VERBATIM rather than nothing: the Mod owns the vocabulary, and a reason we cannot name is still a fact worth
 * reading in the engine's own spelling.
 * </p>
 */
export const DOOR_ENTRY_REASONS: Readonly<Record<string, string>> = Object.freeze({
  greenhouse_ruined: "温室未修复",
  under_construction: "还在盖",
  outside_open_hours: "没到营业时间",
});

/**
 * WHOSE DOOR THIS IS AND WHETHER IT OPENS, printed after the row's tile.
 *
 * <p>
 * WHY THE DESTINATION PRINTS AT ALL. `doorTargets` rows named only their own tile, so four doorways of one farm read as
 * `门 (28,15)`, `门 (64,14)`, `门 (52,15)`, `门 (68,21)` - the destination was on the wire and in no sentence. Measured
 * `multiplayer-loop-460e2549` frame 562: she matched `sourceX === 52 || sourceY === 15`, took the FIRST row at `y = 15`
 * (the ruined greenhouse's), walked there and took a `door_gate_refused`. So the row prints ``→温室``, ``→Cabin``,
 * ``→FarmHouse``: the Mod's own readable name when it sent one, its identity otherwise (a town or a farm already reads
 * as a name, and a building's identity never reaches this line because the Mod publishes `displayName` for it).
 * </p>
 *
 * <p>
 * THE VERDICT HAS THREE ANSWERS, NOT TWO. `enterable: true` prints `能进`; `false` prints `进不去(reason)` with the reason
 * in words; ABSENT prints `能否进入未测` - the door's gate is one the Mod cannot read (the engine's own `ccDoorUnlock`,
 * Caroline-hearts and locker arms, and the festival and friendship clauses of a window that admits the clock). Printing
 * `进不去` for "not measured" would turn every gate nobody checked into a refusal, which is the difference between a door
 * we know is locked and a door we never looked at.
 * </p>
 *
 * <p>
 * THE KIND PRINTS ONLY WHEN IT ADDS A WORD. `buildingType` is the `Data/Buildings` key, so in English it reads the same as
 * the building's own name (`Cabin`, `Barn`, `Greenhouse`) and printing both would be one fact twice; a localized
 * `displayName` (`农舍`) leaves the key the only place the word `Farmhouse` appears, and there it prints.
 * </p>
 */
function doorEntrySuffix(candidate: Record<string, unknown>): string {
  const destination = rowText(candidate.displayName) ?? rowText(candidate.targetLocation);
  if (destination === undefined) return "";
  const kind = rowText(candidate.buildingType);
  const kindTail = kind === undefined || kind === destination ? "" : ` ${kind}`;
  return ` →${destination}${kindTail}${doorEntryVerdict(candidate)}`;
}

/** The three answers `enterable` carries, in the row's own words - see `doorEntrySuffix`. */
function doorEntryVerdict(candidate: Record<string, unknown>): string {
  const enterable = candidate.enterable;
  if (enterable === true) return " 能进";
  if (enterable !== false) return " 能否进入未测";
  const reason = rowText(candidate.notEnterableReason);
  if (reason === undefined) return " 进不去";
  return ` 进不去(${DOOR_ENTRY_REASONS[reason] ?? reason})`;
}

/**
 * One published extent side, as the number of tiles a reader may rely on.
 *
 * `1` is the answer for EVERY absent or unusable value, and that is not a default dressed as a measurement: `1` is the
 * one footprint the wire's own coordinate always meant, so a Mod that omits the pair and a Mod that publishes it agree.
 * A published `0` - a `NetInt` whose initializer never ran - is refused here rather than printed, because a 0-wide bed
 * would read as a measurement that the world is not.
 */
function extentSide(value: unknown): number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 1 && value <= 64 ? value : 1;
}

/**
 * The footprint one row occupies, appended INSIDE its own parentheses: `(9,8 到 10,10)`.
 *
 * <p>
 * WHERE IT SITS IS THE WHOLE DESIGN. The tile stays first and the extent follows it, because every reader of this line
 * that predates the field extracts a coordinate with `\d+,\s*\d+` - the plan compiler, the approach helpers and the
 * refusal messages all do - and a format that put the extent in front of the tile would silently break all of them while
 * looking more readable. A one-tile row prints the bare coordinate it always printed, so nothing that reads this line
 * has to learn a new shape for the common case.
 * </p>
 * <p>
 * It is not decoration either: measured 2026-11-14 (`round57`), the FarmHouse's furniture arrived as five bare
 * coordinates and she spent four turns moving and replacing a piece she could not identify. A 2x3 bed printed as one
 * tile is the same defect one layer down - the extent is what makes "there is something at (9,8)" into "the bed covers
 * (9,8) to (10,10)".
 * </p>
 * <p>
 * IT IS THE FAR CORNER, NOT `[w×h]`. Both spell the same two numbers, and the corner is the one a reader can compare
 * against the tile she stands on: `温室 (25,10 到 31,15)` says where the space the wall occupies ends, which is the
 * question "am I inside it, or on its porch" - measured `round98`, where a cauliflower was sown on the greenhouse's own
 * doorstep because nothing the companion read said a building was there. A count cannot answer that without arithmetic,
 * and arithmetic across two numbers is what she got wrong.
 * </p>
 */
function footprintSuffix(tile: {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}): string {
  return tile.w > 1 || tile.h > 1 ? ` 到 ${String(tile.x + tile.w - 1)},${String(tile.y + tile.h - 1)}` : "";
}

// ---------------------------------------------------------------------------------------------------------------
// A SELECTION over the rows one observation already published.
// ---------------------------------------------------------------------------------------------------------------
//
// `stardew_observe` used to hand the model one bounded view of the whole world and accepted no argument, so the only
// question it could answer was "what is near me" - a 3-wide strip, the row along the fence, or "what is at the tile I
// am about to walk onto" all had to be reconstructed by the model from a square window it did not choose.
//
// A selection is a FILTER over the rows this snapshot already carries, never a second read of the world: the same
// families, the same `ROW_TILE_FIELD_PAIRS` placement, the same `renderTargetFamily` sentence. Nothing here asks the
// Mod anything, so a selection answer costs no bridge round trip and cannot disagree with the observation the model
// is holding.
//
// TWO INPUT FORMS, ONE PREDICATE. A shape is a set of tiles, and a set can be ENUMERATED (`tiles`) or DECIDED
// (`predicates`: an x/y rectangle with an optional stride, and an optional kind filter). The two forms are unioned,
// because a caller that knows three tiles and one strip is asking about their union. There is deliberately no shape
// grammar: a polygon, a circle or a stroke is also just a set, and `tiles` says the same thing with no language to
// validate, version and explain.
//
// THE ANSWER IS ONE SHAPE, whatever the selector: the counts per kind, the nearest rows, and the omissions counted.
// Generality lives in the selector, never in the answer - a model that has to re-parse an unpredictable structure
// mis-reads the shape it has not seen.

/** Tiles a request may enumerate outright. Past this the way out is a rectangle, and the refusal says so. */
export const OBSERVATION_ENUMERATED_TILE_LIMIT = 32;
/** Rectangles one request may name. A union of three strips fits; a hand-built mask does not. */
export const OBSERVATION_SELECTION_RANGE_LIMIT = 8;
/**
 * Tiles the named rectangles may cover, deduplicated.
 *
 * The count is EXACT, which is why this bound exists: the answer states how many tiles the request named, and a
 * number derived from `width × height` arithmetic would disagree with the tiles the rows are matched against as soon
 * as two rectangles overlap. Under this bound the named tiles are enumerated into one set and counted.
 */
export const OBSERVATION_SELECTION_TILE_LIMIT = 4096;
/** Rows one kind names before the answer counts the rest. Wider than `MAX_TARGET_TILES_SHOWN`: a sixty-tile strip needs all 60 rows. */
export const OBSERVATION_SELECTION_ROWS_LIMIT_MAX = 64;

/** One axis of a rectangle: the tiles it names are `from`, `from + step`, … `to`. */
export type SelectionAxis = Readonly<{ from: number; to: number; step?: number }>;

/**
 * One condition over the three fields a published row already carries: `x`, `y` and the family it came from.
 *
 * An axis pair is a rectangle, a `step` is the stride inside it, and `kinds` names the families. Neither is required
 * on its own: `kinds` alone selects every published row of those kinds wherever it stands, which is what a
 * kind-and-no-place question means and is reported as a condition that names no tile.
 */
export type SelectionPredicate = Readonly<{
  x?: SelectionAxis;
  y?: SelectionAxis;
  kinds?: readonly string[];
}>;

/** What a caller selected: enumerated tiles, decided conditions, or both. */
export type ObservationSelection = Readonly<{
  predicates: readonly SelectionPredicate[];
  tiles: readonly (readonly [number, number])[];
}>;

/** How many tiles one axis names, counted from its own stride. `step: 2` over 18…37 names 10, not 20. */
export function axisTileCount(axis: SelectionAxis): number {
  return Math.floor((axis.to - axis.from) / (axis.step ?? 1)) + 1;
}

/** The tiles one request named, deduplicated: the population the answer's tile counts are taken over. */
export function namedSelectionTiles(selection: ObservationSelection): ReadonlySet<string> {
  const keys = new Set<string>();
  for (const [x, y] of selection.tiles) keys.add(tileKey(x, y));
  for (const predicate of selection.predicates) {
    const x = predicate.x;
    const y = predicate.y;
    if (x === undefined || y === undefined) continue;
    for (let tileX = x.from; tileX <= x.to; tileX += x.step ?? 1)
      for (let tileY = y.from; tileY <= y.to; tileY += y.step ?? 1) keys.add(tileKey(tileX, tileY));
  }
  return keys;
}

/** One selected row, in the shape `renderTargetFamily` prints. */
export type SelectedRow = Readonly<{
  x: number;
  y: number;
  name: string | undefined;
  /** What the ground under the row is, as `surfaceSuffix` prints it: ` 石地(温室)`, ` 土地`, or `""`. */
  surface: string;
  state: string;
  /** Where a structure's door is and which rows in front of it are its own, as `buildingSceneSuffix` prints it. */
  scene: string;
  /** The row's declared trading window (or its not-measured reason), as `declaredWindowSuffix` prints it. */
  window: string;
  w: number;
  h: number;
}>;

/**
 * What one kind's rows in the selection say - the THREE ZEROES, kept apart.
 *
 * `measured` means rows fell inside. `empty` means the family published and the selection lies where this
 * observation was looking, so the zero is a reading. `beyond_extent` means the family published rows somewhere this
 * observation DID look and the selection lies outside that extent: the zero is the extent's edge, not the world's
 * silence. `not_published` means the observation carries no such family at all, which is `not measured` - the oldest
 * distinction in this repository, and the one a single `0` erases.
 */
export type SelectedKindCoverage = "measured" | "empty" | "beyond_extent" | "not_published";

/**
 * One kind's rows inside the selection, with everything the answer does not name counted.
 *
 * THE ROW TYPE IS THE ANSWER'S, not this type's: a published family's rows are `SelectedRow`, and the tiles a rectangle
 * read returned are `TileAreaRow`. Both carry a tile, which is all the accounting below needs.
 */
export type SelectedKind<Row extends Readonly<{ x: number; y: number }> = SelectedRow> = Readonly<{
  kind: string;
  label: string;
  /** Rows of this kind the selection picked. The answer's summary states this number and nothing else. */
  count: number;
  /** The nearest `limit` of them. */
  shown: readonly Row[];
  /** Picked rows this answer does not name: the cap, plus every row carrying no readable tile. */
  omitted: number;
  /** Picked rows with no readable tile. Counted in `count` and in `omitted`, never silently dropped. */
  unplaced: number;
  /** Rows the family published in the whole observation: the ceiling beside the count. */
  published: number;
  coverage: SelectedKindCoverage;
}>;

/** The tiles a request named, and what happened to each: every named tile lands in exactly one bucket. */
export type SelectionTiles = Readonly<{
  named: number;
  /** Named tiles at least one selected row stands on. */
  withRows: number;
  /** Named tiles inside the published extent with no selected row: measured, and empty. */
  empty: number;
  /** Named tiles outside the published extent: unreadable, and named rather than reported as zero. */
  unreadable: number;
  /** The first few unreadable tiles, so the answer says WHICH part of itself it could not read. */
  unreadableNamed: readonly string[];
  /** Conditions that filter by kind alone and therefore name no tile at all. */
  kindOnlyConditions: number;
}>;

/** The fields every selection answer carries, whatever it was answered FROM. */
type SelectionAnswerFields = Readonly<{
  verdict: "measured" | "empty" | "beyond_extent" | "not_measured";
  tiles: SelectionTiles;
  /** Families this observation published that the request's kind filter left out of this answer. */
  kindsOutsideScope: number;
  /** The extent of every row this observation published, or `undefined` when it published none it could place. */
  extent: Readonly<{ x0: number; y0: number; x1: number; y1: number }> | undefined;
  /** How the refusal codes spell this selection, so a code names the question it refused. */
  spelling: string;
  /** The model-facing block: counts first, then the nearest rows, then every absence named. */
  text: string;
}>;

/**
 * One answer shape for every selector, in the row type of the question that was asked.
 *
 * A SELECTION IS A QUESTION ABOUT TILES, so the answer's `rowType` says which reading produced it: `family` is the rows
 * the observation already published (`selectObservedRows`), `tile` is the rectangle the Mod read for this call
 * (`selectTileAreaRows`). The counts, the omission, the three zeroes and the block's shape are one in both.
 */
export type FamilySelectionAnswer = SelectionAnswerFields &
  Readonly<{ rowType: "family"; kinds: readonly SelectedKind[] }>;
export type TileSelectionAnswer = SelectionAnswerFields &
  Readonly<{
    rowType: "tile";
    kinds: readonly SelectedKind<TileAreaRow>[];
    /**
     * The rectangle as characters, when it was small enough and fully read to be drawn (see `TileGrid`).
     *
     * IT TRAVELS ON THE ANSWER because the conservation gate re-counts these cells against the rows they were built
     * from: a grid that lived only inside `text` could disagree with the counts and nothing could tell.
     */
    grid?: TileGrid;
  }>;
export type SelectionAnswer = FamilySelectionAnswer | TileSelectionAnswer;

const tileKey = (x: number, y: number): string => `${String(x)},${String(y)}`;

function axisAdmits(axis: SelectionAxis | undefined, value: number): boolean {
  if (axis === undefined) return true;
  const step = axis.step ?? 1;
  return value >= axis.from && value <= axis.to && (value - axis.from) % step === 0;
}

/** Whether one axis names at least one value in `[low, high]`, which is how a stride is compared with an extent. */
function axisMeetsRange(axis: SelectionAxis | undefined, low: number, high: number): boolean {
  if (axis === undefined) return true;
  const step = axis.step ?? 1;
  const start = Math.max(axis.from, low);
  const first = start + ((step - ((start - axis.from) % step)) % step);
  return first <= Math.min(axis.to, high);
}

/** Whether a predicate admits a row that carries a place. */
function predicateAdmitsRow(
  predicate: SelectionPredicate,
  family: string,
  tile: Readonly<{ x: number; y: number }>,
): boolean {
  if (predicate.kinds !== undefined && !predicate.kinds.includes(family)) return false;
  return axisAdmits(predicate.x, tile.x) && axisAdmits(predicate.y, tile.y);
}

/**
 * Whether a predicate admits a row that carries NO place.
 *
 * A row with no readable tile can satisfy a kind filter and can never satisfy a coordinate one, so it is selected by
 * a kind-only condition and by nothing else. It is still a row the response must account for: the answer counts it and
 * says it could not be placed.
 */
function predicateAdmitsUnplacedRow(predicate: SelectionPredicate, family: string): boolean {
  return (
    (predicate.kinds === undefined || predicate.kinds.includes(family)) &&
    predicate.x === undefined &&
    predicate.y === undefined
  );
}

/** The families one predicate puts in scope, or `undefined` for "every family the observation published". */
function scopedKinds(selection: ObservationSelection): ReadonlySet<string> | undefined {
  const named = new Set<string>();
  for (const predicate of selection.predicates) {
    if (predicate.kinds === undefined) return undefined;
    for (const kind of predicate.kinds) named.add(kind);
  }
  return selection.tiles.length === 0 ? named : undefined;
}

/** The extent of every placeable row the observation published, or `undefined` when it published none. */
export function observedRowExtent(
  snapshot: Snapshot,
): Readonly<{ x0: number; y0: number; x1: number; y1: number }> | undefined {
  let extent: { x0: number; y0: number; x1: number; y1: number } | undefined;
  for (const family of Object.keys(TARGET_FAMILY_LABELS)) {
    const value = (snapshot as unknown as Record<string, unknown>)[family];
    if (!Array.isArray(value)) continue;
    for (const tile of placedTargetTiles(value, ROW_STATE_FIELDS[family])) {
      extent =
        extent === undefined
          ? { x0: tile.x, y0: tile.y, x1: tile.x, y1: tile.y }
          : {
              x0: Math.min(extent.x0, tile.x),
              y0: Math.min(extent.y0, tile.y),
              x1: Math.max(extent.x1, tile.x),
              y1: Math.max(extent.y1, tile.y),
            };
    }
  }
  return extent === undefined ? undefined : Object.freeze(extent);
}

/**
 * The rows one selection picks out of the observation's published families, counted per kind.
 *
 * ORDER is the module's own: Chebyshev distance from her tile, then x, then y - the ranking `nearbyTargetFamilies`
 * uses, so the nearest row of a strip is the one she reaches first and two snapshots render two equal sentences.
 *
 * The counts are taken ONCE, over the families this snapshot publishes. Nothing is re-read from the world and nothing
 * is re-derived from the text: `count` is the picked population, `shown` is its nearest `limit`, and `omitted` is
 * counted from the picked lists rather than subtracted in a second place.
 */
export function selectObservedRows(
  snapshot: Snapshot,
  selection: ObservationSelection,
  limit: number,
): FamilySelectionAnswer {
  const named = namedSelectionTiles(selection);
  const extent = observedRowExtent(snapshot);
  const scope = scopedKinds(selection);
  const actor = snapshot.tile;
  const readableActor = Number.isFinite(actor?.x) && Number.isFinite(actor?.y);
  const distance = (tile: Readonly<{ x: number; y: number }>): number =>
    readableActor ? discoveryDistance(actor, tile) : 0;
  const admits = (family: string, tile: Readonly<{ x: number; y: number }>): boolean =>
    named.has(tileKey(tile.x, tile.y)) ||
    selection.predicates.some((predicate) => predicateAdmitsRow(predicate, family, tile));

  const tilesWithRows = new Set<string>();
  const tilesUnreadable = new Set<string>();
  const kinds: SelectedKind[] = [];
  let kindsOutsideScope = 0;
  let kindOnlyConditions = 0;
  for (const predicate of selection.predicates)
    if (predicate.x === undefined && predicate.y === undefined) kindOnlyConditions += 1;

  for (const [family, label] of Object.entries(TARGET_FAMILY_LABELS)) {
    const value = (snapshot as unknown as Record<string, unknown>)[family];
    const inScope = scope === undefined || scope.has(family);
    if (!inScope) {
      if (Array.isArray(value) && value.length > 0) kindsOutsideScope += 1;
      continue;
    }
    if (!Array.isArray(value)) {
      kinds.push(
        Object.freeze({
          kind: family,
          label,
          count: 0,
          shown: Object.freeze([]),
          omitted: 0,
          unplaced: 0,
          published: 0,
          coverage: "not_published" as const,
        }),
      );
      continue;
    }
    const placeable = placedTargetTiles(value, ROW_STATE_FIELDS[family], ROW_KIND_WORDS[family], family);
    const picked = placeable.filter((tile) => admits(family, tile));
    for (const tile of picked) tilesWithRows.add(tileKey(tile.x, tile.y));
    const unplaced = value.length - placeable.length;
    const pickedUnplaced = selection.predicates.some((predicate) => predicateAdmitsUnplacedRow(predicate, family))
      ? unplaced
      : 0;
    const ordered = [...picked].sort(
      (left, right) => distance(left) - distance(right) || left.x - right.x || left.y - right.y,
    );
    const shown = ordered.slice(0, limit);
    const count = picked.length + pickedUnplaced;
    // Counted, not subtracted: the rows the answer does not name are the picked ones past the cap, plus every row it
    // could not place. `count === shown.length + omitted` is then a claim the gate can falsify instead of an identity.
    const omitted = ordered.reduce((total, _tile, index) => total + (index < shown.length ? 0 : 1), 0) + pickedUnplaced;
    kinds.push(
      Object.freeze({
        kind: family,
        label,
        count,
        shown: Object.freeze(shown.map((tile) => Object.freeze(tile))),
        omitted,
        unplaced: pickedUnplaced,
        published: value.length,
        coverage: coverageOf(count, value.length, placeable.length, selection, extent),
      }),
    );
  }

  for (const key of named) {
    const [x, y] = key.split(",").map((part) => Number(part)) as [number, number];
    if (tilesWithRows.has(key)) continue;
    // THE EXTENT IS NOT A COVERAGE MAP. It is the bounding box of the rows this snapshot happened to publish, and
    // those rows are cut to the actor's own publication window - the `discoveryRadius` THIS snapshot published. So a tile
    // can sit inside the box and still never have been looked at: measured
    // 2026-11-30, `paired-verify-48`, her own call - `select: [{x:42..61, y:17..19, kinds:[weedTargets,
    // debrisTargets, rockSourceTargets, treeChopSourceTargets, ...]}]` from (45,9) - answered `0 格有行 · 60 格测过
    // 是空的 · 0 格未覆盖` and "选中范围确实是空的" about a strip that held weeds, a twig, a tree at 45,17 and a
    // cabin build site. A zero inside the box is a MEASURED zero only when the window that produces rows also
    // reached that tile.
    const insideExtent = extent !== undefined && x >= extent.x0 && x <= extent.x1 && y >= extent.y0 && y <= extent.y1;
    const insidePublicationWindow =
      readableActor &&
      withinDiscoveryWindow(actor as Readonly<{ x: number; y: number }>, { x, y }, snapshot.discoveryRadius);
    if (!(insideExtent && insidePublicationWindow)) tilesUnreadable.add(key);
  }
  const unreadableNamed = [...tilesUnreadable]
    .sort((left, right) => left.localeCompare(right, "en", { numeric: true }))
    .slice(0, MAX_COUNTED_FAMILIES_NAMED)
    .map((key) => key.replace(",", "，"));
  const tiles: SelectionTiles = Object.freeze({
    named: named.size,
    withRows: tilesWithRows.size,
    empty: named.size - tilesWithRows.size - tilesUnreadable.size,
    unreadable: tilesUnreadable.size,
    unreadableNamed: Object.freeze(unreadableNamed),
    kindOnlyConditions,
  });
  const answer: FamilySelectionAnswer = Object.freeze({
    rowType: "family" as const,
    verdict: verdictOf(kinds, tiles),
    tiles,
    kinds: Object.freeze(kinds),
    kindsOutsideScope,
    extent,
    spelling: selectionSpelling(selection, named.size),
    text: "",
  });
  return Object.freeze({
    ...answer,
    text: renderSelectionAnswer(answer, snapshot.revision, snapshot.fishingAdmitsHere),
  });
}

/** How one kind's picked rows are classified: the three zeroes, plus the one non-zero answer. */
function coverageOf(
  count: number,
  published: number,
  placed: number,
  selection: ObservationSelection,
  extent: Readonly<{ x0: number; y0: number; x1: number; y1: number }> | undefined,
): SelectedKindCoverage {
  if (count > 0) return "measured";
  // A family that published nothing, or whose every row carries no place, was still measured: the observation says
  // the kind has nothing in it, and no extent can contradict a set of rows that has no coordinate to be outside of.
  if (published === 0 || placed === 0 || extent === undefined) return "empty";
  return selectionMeetsExtent(selection, extent) ? "empty" : "beyond_extent";
}

/** Whether anything the request names could lie inside `extent` at all. */
function selectionMeetsExtent(
  selection: ObservationSelection,
  extent: Readonly<{ x0: number; y0: number; x1: number; y1: number }>,
): boolean {
  for (const [x, y] of selection.tiles)
    if (x >= extent.x0 && x <= extent.x1 && y >= extent.y0 && y <= extent.y1) return true;
  for (const predicate of selection.predicates) {
    if (predicate.x === undefined && predicate.y === undefined) return true;
    if (axisMeetsRange(predicate.x, extent.x0, extent.x1) && axisMeetsRange(predicate.y, extent.y0, extent.y1))
      return true;
  }
  return false;
}

function verdictOf(
  kinds: readonly Readonly<{ coverage: SelectedKindCoverage }>[],
  tiles: SelectionTiles,
): SelectionAnswer["verdict"] {
  const measured = kinds.some((kind) => kind.coverage === "measured");
  if (measured) return "measured";
  const published = kinds.filter((kind) => kind.coverage !== "not_published");
  if (published.length === 0) return "not_measured";
  if (tiles.named > 0 && tiles.withRows === 0 && tiles.empty === 0) return "beyond_extent";
  if (published.some((kind) => kind.coverage === "empty")) return "empty";
  return "beyond_extent";
}

/** The selection as the refusal codes spell it: short, deterministic, and the same string every time. */
function selectionSpelling(selection: ObservationSelection, namedTileCount: number): string {
  const parts: string[] = [];
  if (selection.tiles.length > 0) parts.push(`tiles:${String(selection.tiles.length)}`);
  for (const predicate of selection.predicates) {
    const axes: string[] = [];
    if (predicate.x !== undefined)
      axes.push(`x${String(predicate.x.from)}-${String(predicate.x.to)}/${String(predicate.x.step ?? 1)}`);
    if (predicate.y !== undefined)
      axes.push(`y${String(predicate.y.from)}-${String(predicate.y.to)}/${String(predicate.y.step ?? 1)}`);
    if (predicate.kinds !== undefined) axes.push(`k:${[...predicate.kinds].sort().join("+")}`);
    if (axes.length > 0) parts.push(axes.join(","));
  }
  return parts.length === 0 ? `tiles:${String(namedTileCount)}` : parts.join("+");
}

/**
 * The model-facing block.
 *
 * The counts come first because they are the answer, and the rows come after them because they are the address. Every
 * family the request put in scope is accounted for: rows it picked, or the "nothing here" line, or `未测`, or the
 * extent sentence. A family that printed nothing would be the one omission this block cannot have.
 */
export const SELECTION_UNCOVERED_TILES_HINT =
  "未覆盖的格这次没有看过，不等于空：去掉 kinds 重问这块（矩形只给 x、y，Mod 会逐格重读；要单独几格就写在 `stardew_observe` 的顶层 `tiles` 参数里，不是 `select` 的条件里）。";

function renderSelectionAnswer(
  answer: FamilySelectionAnswer,
  revision: number,
  fishingAdmitsHere?: boolean | null,
): string {
  const lines: string[] = [];
  const named = answer.tiles.named;
  const conditions = answer.tiles.kindOnlyConditions;
  lines.push(
    `选中（revision ${String(revision)}）：${
      named === 0 ? "只按 kind 过滤，不限位置" : `命名 ${String(named)} 格`
    }${conditions === 0 ? "" : `；另有 ${String(conditions)} 个只按 kind 的条件`}。只过滤这次观察已经发布的行，没有重读世界。`,
  );
  if (named > 0)
    lines.push(
      `格子：${String(answer.tiles.withRows)} 格有行 · ${String(answer.tiles.empty)} 格测过是空的 · ${String(
        answer.tiles.unreadable,
      )} 格未覆盖${answer.tiles.unreadableNamed.length === 0 ? "" : `（这次观察没有发布到那里：${answer.tiles.unreadableNamed.join("、")}）`}`,
    );
  // UNCOVERED TILES ARE AN ANSWER WITH A NEXT STEP, and the steps are the surface's own: a selection that names no
  // `kinds` is answered by the Mod PER TILE - a rectangle under `select: [{x,y}]`, or the coordinates themselves under
  // `tiles` - so a reader who asked for families over a far shape can ask the same shape again and be told what is on
  // each tile. Measured 2026-11-30 (`paired-verify-51`): she asked 42..61 x 17..19 from (45,9) with kinds and got
  // `59 格未覆盖`; the honest zero alone left her with nothing to act on.
  if (answer.tiles.unreadable > 0)
    lines.push(
      // THE TWO WAYS ARE NAMED AT THE LEVEL THEY LIVE AT: a rectangle is a `select` condition (`x` + `y`), while a point
      // set is the TOP-LEVEL `tiles` argument - writing coordinates into a condition is refused, so a sentence that says
      // only "列表 `tiles`" leaves the reader to guess which level it belongs to.
      SELECTION_UNCOVERED_TILES_HINT,
    );
  const measured = answer.kinds.filter((kind) => kind.count > 0);
  const totalRows = measured.reduce((total, kind) => total + kind.count, 0);
  const totalShown = measured.reduce((total, kind) => total + kind.shown.length, 0);
  const totalOmitted = measured.reduce((total, kind) => total + kind.omitted, 0);
  if (totalRows > 0)
    lines.push(
      `这块里的行：${measured.map((kind) => `${kind.label} ${String(kind.count)}`).join(" · ")}（共 ${String(totalRows)} 行；列出 ${String(totalShown)} 行，其余 ${String(totalOmitted)} 格未列出）`,
    );
  for (const kind of measured.slice(0, MAX_TARGET_FAMILIES_SHOWN))
    lines.push(
      `${renderTargetFamily(kind.label, kind.count, kind.shown, kind.omitted)}${
        kind.unplaced === 0 ? "" : `（其中 ${String(kind.unplaced)} 行没有坐标）`
      }`,
    );
  const droppedFamilies = measured.slice(MAX_TARGET_FAMILIES_SHOWN);
  if (droppedFamilies.length > 0)
    lines.push(
      `其余 ${String(droppedFamilies.length)} 类有行未列出：${droppedFamilies
        .slice(0, MAX_COUNTED_FAMILIES_NAMED)
        .map((kind) => kind.label)
        .join("、")}`,
    );
  const emptyKinds = answer.kinds.filter((kind) => kind.coverage === "empty");
  if (emptyKinds.length > 0) lines.push(`选中范围里没有：${countedFamilyNames(emptyKinds)}`);
  const beyond = answer.kinds.filter((kind) => kind.coverage === "beyond_extent");
  if (beyond.length > 0)
    lines.push(
      `范围外：${countedFamilyNames(beyond)}——这些 kind 已发布的行都在${
        answer.extent === undefined
          ? "别处"
          : ` x ${String(answer.extent.x0)}～${String(answer.extent.x1)} / y ${String(answer.extent.y0)}～${String(answer.extent.y1)} 内`
      }，与选中范围不相交；0 是没覆盖到，不是没有。`,
    );
  const unmeasured = answer.kinds.filter((kind) => kind.coverage === "not_published");
  if (unmeasured.length > 0)
    lines.push(`未测：${countedFamilyNames(unmeasured)}——这次观察没有发布这些 kind，所以不是 0。`);
  if (answer.kindsOutsideScope > 0)
    lines.push(`按 kind 过滤掉的还有 ${String(answer.kindsOutsideScope)} 类有行，不在本次选择里。`);
  if (totalRows === 0) lines.push(verdictSentence(answer));
  if (
    fishingAdmitsHere === false &&
    answer.kinds.some((kind) => kind.kind === "waterTargets" && kind.coverage === "empty")
  )
    lines.push(
      "说明：当前地图不允许钓鱼（fishingAdmitsHere=false），整张地图都不会发布可下竿的水面；这一类目标只会在允许钓鱼的户外水域出现。",
    );
  return lines.join("\n");
}

/** A bounded list of family labels with the rest counted, the shape the "nothing here" line already uses. */
function countedFamilyNames(kinds: readonly SelectedKind[]): string {
  const named = kinds.slice(0, MAX_COUNTED_FAMILIES_NAMED).map((kind) => kind.label);
  return `${named.join("、")}${kinds.length > named.length ? ` 等 ${String(kinds.length)} 类` : ""}`;
}

/** The sentence a selection with no rows answers with, and the three zeroes it must keep apart. */
function verdictSentence(answer: SelectionAnswer): string {
  if (answer.verdict === "beyond_extent") return "选中范围整块在这次观察的已发布范围之外：这不是空的，是没覆盖到。";
  if (answer.verdict === "empty") return "这块里一行都没有，而且这些 kind 这次观察都测量到了：选中范围确实是空的。";
  if (answer.verdict === "not_measured") return "未测：这次观察没有发布可答的 kind，范围里没有任何可读的行。";
  return "";
}

// ---------------------------------------------------------------------------------------------------------------
// A RECTANGLE: the one question a published row cannot answer.
// ---------------------------------------------------------------------------------------------------------------
//
// A family row says only WHERE something stands, and the families an observation publishes are a square window around
// the actor. A task with a SHAPE - "the patch she picked out", "the row along the fence" - asks a different question:
// what is on every tile of THIS rectangle, the empty ones included, and can the actor stand on each. Measured
// `round42`: a sixty-tile request produced a 7x8 blob at 55% density from the published families while the companion
// re-observed every three or four tiles and inferred her own work from the list's silence.
//
// So a selection that names a rectangle is answered by ONE `tile_area_request`: the Mod reads the tiles of the location
// the actor is standing in, and the ANSWER KEEPS THE SELECTION'S OWN SHAPE - per-kind counts (the kind is the tile's
// `occupantKind`, the word a `for_each` `where: [{ occupant: ... }]` filter is decided against), the nearest rows with
// every fact a plan needs, and every tile the answer did not read counted and named.

/**
 * The word the Mod publishes for a tile nothing stands on - `TileOccupantKind.None`, which is
 * `FarmhandForEachHealing.NoOccupant`.
 *
 * ONE HOST COPY, held to the Mod's constant by `tool-capability-lost-in-a-merge.test.ts`. The "measured empty" bucket is
 * decided by THIS word, so a Mod-side rename the Host did not follow would move every free tile into `withRows` and the
 * three zeroes would report a strip of open ground as full.
 */
export const TILE_OCCUPANT_NONE = "none";

/** The rectangle one selection names outright: the north-west tile, then its width and height in tiles. */
export type SelectionRectangle = Readonly<{ x: number; y: number; w: number; h: number }>;

/**
 * The one rectangle a selection names, or `null` when the selection is a question about published rows instead.
 *
 * THE BOUNDARY IS THE SELECTED THING. `kinds` names FAMILIES and a family row is what it filters, so a kind filter stays
 * with `selectObservedRows`. One rectangle with no kind filter is the question only the Mod can answer, because it is
 * about tiles no family would have published. A stride stays with the rectangle: it chooses which of the READ tiles the
 * answer counts, and it is the rectangle's own arithmetic. `spatialQuery` below is the whole reading, points included.
 */
export function selectionRectangle(selection: ObservationSelection): SelectionRectangle | null {
  if (selection.tiles.length > 0 || selection.predicates.length !== 1) return null;
  const [predicate] = selection.predicates;
  if (predicate === undefined || predicate.kinds !== undefined) return null;
  if (predicate.x === undefined || predicate.y === undefined) return null;
  return Object.freeze({
    x: predicate.x.from,
    y: predicate.y.from,
    w: predicate.x.to - predicate.x.from + 1,
    h: predicate.y.to - predicate.y.from + 1,
  });
}

/**
 * Every shape a spatial question comes in, as the ONE authority the dispatch and its gate both read.
 *
 * `rectangle` is a rectangle with no kind filter: its tiles, read now. `points` is an enumeration of coordinates with no
 * kind filter: the same live channel, answered for exactly the tiles that were named - a named coordinate is a tile the
 * Mod can read wherever it stands, and answering it out of the six-tile published snapshot reported real trees as
 * `未覆盖` merely for lying outside a publication radius (measured 2026-12-05, `cadc09cb` line 24). `rows` is everything
 * else: a kind filter names FAMILIES the observation already published, and a union of shapes cannot be one frame.
 */
export type SpatialQueryShape = "rectangle" | "points" | "rows";

/** The population a dispatch gate examines: every shape a spatial question comes in. */
export const SPATIAL_QUERY_SHAPES: readonly SpatialQueryShape[] = Object.freeze([
  "rectangle",
  "points",
  "rows",
] as const);

/** One selection read as the question it is: the shape, and the tiles that shape names. */
export type SpatialQuery =
  | Readonly<{ shape: "rectangle"; rectangle: SelectionRectangle }>
  | Readonly<{ shape: "points"; points: readonly Readonly<{ x: number; y: number }>[] }>
  | Readonly<{ shape: "rows" }>;

/**
 * The shape one selection is, and the tiles it names when that shape is read live.
 *
 * The order matters and is the vocabulary's own: the rectangle first (`selectionRectangle`), then a bare enumeration of
 * coordinates, then everything else. A selection that names points AND a rectangle is a union of two frames the Mod
 * cannot be asked for at once, so it stays on the published rows rather than silently answering half of itself.
 */
export function spatialQuery(selection: ObservationSelection): SpatialQuery {
  const rectangle = selectionRectangle(selection);
  if (rectangle !== null) return Object.freeze({ shape: "rectangle" as const, rectangle });
  if (selection.predicates.length === 0 && selection.tiles.length > 0)
    return Object.freeze({
      shape: "points" as const,
      points: Object.freeze(selection.tiles.map(([x, y]) => Object.freeze({ x, y }))),
    });
  return Object.freeze({ shape: "rows" as const });
}

/**
 * THE WORDS A TREE'S OWN FACTS ARE SAID IN, one presence word per fact that is TRUE and NOTHING for a fact that is
 * false - except the moss flag, which is stated BOTH ways on a mature tree (see `treePresenceWords`).
 *
 * A presence word is the shape the owner asked for: `(62,18) 青苔` says a mossy tree stands there and `(62,18) 无苔` says a
 * mature tree stands there without moss - never `moss true` / `moss false`, because a flag spends the line on the engine's
 * spelling instead of on the fact. `treeSpecies` is printed as the engine's own id (`Oak`), which is the only species word
 * the Mod has: a translation table here would be a second vocabulary for one fact.
 *
 * WHY MOSS IS THE ONE SYMMETRIC FLAG: moss is the difference between `chop_tree` and `harvest_tree_moss` on a tree that is
 * otherwise identical, so "no word" left the companion unable to tell "no moss" from "not read" and made it re-observe
 * the same tile (measured 2026-12-05, `cadc09cb`). A young tree has no moss to state, so its line stays silent.
 */
const TREE_MOSS_WORD = "青苔";
const TREE_NO_MOSS_WORD = "无苔";
const TREE_STUMP_WORD_BASE = "树墩";
const TREE_STUMP_KIND = "tree_stump";
const TREE_STUMP_CLEAR_WORD = "可斧清";
const TREE_STUMP_WORD = `${TREE_STUMP_WORD_BASE}(${TREE_STUMP_KIND})`;
const HARDWOOD_STUMP_KIND = "stump";
const HARDWOOD_STUMP_WORD = "硬木树桩";
const TREE_TAPPED_WORD = "取汁器";
const TREE_STAGE_WORD = "成长";

export const TILE_PRESENCE_WORDS = Object.freeze({
  tillable: "可锄",
  untillable: "不可锄",
  hoed: ROW_STATE_FIELDS.soilTiles?.label ?? "已锄",
  watered: "已浇水",
  // THE OTHER HALF OF THE GRID'S CROP SYMBOLS, and the only word in this table that is a CLASS rather than a tile's own
  // state: `+` and `*` say watered-or-not for sixty tiles at once, so the legend has to say it once, in the words the
  // detail lines already use - `作物(未浇水)` beside `已浇水`, never a second shorter spelling of the same fact.
  notWatered: "未浇水",
  crop: "有作物",
  passable: "可过",
  impassable: "不可过",
  treeMoss: TREE_MOSS_WORD,
  treeNoMoss: TREE_NO_MOSS_WORD,
  treeStump: TREE_STUMP_WORD,
  treeTapped: TREE_TAPPED_WORD,
  treeStage: TREE_STAGE_WORD,
});

const IMPASSABLE_DEFAULT_KINDS: ReadonlySet<string> = new Set([
  "stone",
  "tree",
  "tree_stump",
  "stump",
  "weed",
  "twig",
  "wood",
  "chest",
  "machine",
  "fence",
  "bush",
  "building",
  "furniture",
  "map_boundary",
  "resourceclump",
  "boulder",
  "log",
  "debris",
  "object",
]);

function formatObservedEntry(head: string, attrs: readonly string[]): string {
  return attrs.length === 0 ? head : `${head} ${attrs.join(" ")}`;
}

function renderCategoryGroup(header: string, entries: readonly string[], tail = ""): string {
  if (entries.length === 0) return `${header}${tail}`;
  const separator = header.endsWith("：") ? "" : " ";
  return `${header}${separator}${entries.join(" ")}${tail}`;
}

function defaultPassableForTile(row: TileAreaRow): boolean {
  if (row.occupantKind === TILE_OCCUPANT_NONE) return row.surface !== "water";
  return !IMPASSABLE_DEFAULT_KINDS.has(row.occupantKind);
}

function tileSurfaceWord(surface: string): string {
  return SURFACE_LABELS[surface] ?? surface;
}

function tileTillableWord(row: TileAreaRow): string | null {
  if (
    row.occupantKind === TILE_OCCUPANT_NONE &&
    row.tillable === false &&
    row.hoed !== true &&
    (row.surface === "soil" || row.surface === "dirt" || row.surface === "grass")
  ) {
    return TILE_PRESENCE_WORDS.untillable;
  }
  if (row.tillable === true && row.surface !== "soil" && row.surface !== "dirt") {
    return TILE_PRESENCE_WORDS.tillable;
  }
  return null;
}

function tileOccupantWord(row: TileAreaRow): string | null {
  if (
    row.occupant === TILE_OCCUPANT_NONE ||
    row.occupant === "object" ||
    row.occupant === "resourceclump" ||
    row.occupant === "map_boundary" ||
    row.occupantKind === "building" ||
    row.occupant === row.occupantKind
  )
    return null;
  if (row.occupantKind === "tree_stump" && row.occupant === "stump") return null;
  return row.occupant;
}

/**
 * One tree's true facts as presence words, or `null` when the row carries no tree.
 *
 * NULL IS NOT FALSE, and that is the whole point of the five fields: a tile no tree stands on publishes `null` for each
 * of them, and a tile a tree stands on publishes `false` for the states it does not have. Only the second case can reach
 * this function, so a grass tile never reads as a felled tree.
 *
 * MOSS IS SAID BOTH WAYS ON A MATURE TREE, and only there: `treeGrowthStage >= MATURE_TREE_GROWTH_STAGE` is a tree the
 * game can fell or harvest, and moss is what decides which of the two applies. Saying nothing when the flag is false left
 * two states printing the same line, so the companion could not tell "this tree has no moss" from "this tree was never
 * read" and re-observed the tile to find out (`cadc09cb`, 2026-12-05). A sapling has nothing to say about moss and prints
 * nothing, which is the same rule the presence words already follow.
 */
function treePresenceWords(row: TileAreaRow): readonly string[] | null {
  if (
    row.treeSpecies === null &&
    row.treeGrowthStage === null &&
    row.treeMoss === null &&
    row.treeStump === null &&
    row.treeTapped === null
  )
    return null;
  const words: string[] = [];
  const mature = typeof row.treeGrowthStage === "number" && row.treeGrowthStage >= MATURE_TREE_GROWTH_STAGE;
  if (row.treeMoss === true) words.push(TREE_MOSS_WORD);
  else if (mature && row.treeMoss === false) words.push(TREE_NO_MOSS_WORD);
  if (row.treeStump === true) words.push(`${TREE_STUMP_WORD_BASE}(${TREE_STUMP_KIND})`, TREE_STUMP_CLEAR_WORD);
  if (row.treeTapped === true) words.push(TREE_TAPPED_WORD);
  // THE STAGE IS A VALUE, NOT A PRESENCE: 5 and up is a mature tree and below it is a sapling, which is why it prints
  // its number instead of a word - a caller deciding whether a tree can be chopped needs the reading, not the label.
  if (row.treeGrowthStage !== null) words.push(`${TREE_STAGE_WORD}${String(row.treeGrowthStage)}`);
  if (row.treeSpecies !== null) words.push(row.treeSpecies);
  return words;
}

/** One tile's coordinate as the answer writes it. */
function tileCoordinate(tile: Readonly<{ x: number; y: number }>): string {
  return `(${String(tile.x)},${String(tile.y)})`;
}

/** One tile row's words, before they are joined to the coordinate: the sparse presence words §3 asks for. */
function tileRowWords(row: TileAreaRow, includeSurface: boolean): readonly string[] {
  const words: string[] = [];
  const occupantWord = tileOccupantWord(row);
  if (occupantWord !== null) words.push(occupantWord);
  if (includeSurface) words.push(tileSurfaceWord(row.surface));
  const tillWord = tileTillableWord(row);
  if (tillWord !== null) words.push(tillWord);
  if (row.hoed === true) words.push(TILE_PRESENCE_WORDS.hoed);
  if (row.watered === true) words.push(TILE_PRESENCE_WORDS.watered);
  if (row.crop === true) words.push(TILE_PRESENCE_WORDS.crop);
  if (row.passable !== defaultPassableForTile(row)) {
    words.push(row.passable ? TILE_PRESENCE_WORDS.passable : TILE_PRESENCE_WORDS.impassable);
  }
  const tree = treePresenceWords(row);
  if (tree !== null) words.push(...tree);
  if (typeof row.detail === "string" && row.detail.trim().length > 0) words.push(row.detail.trim());
  const toolBlock = tileToolBlockWord(row);
  if (toolBlock !== null) words.push(toolBlock);
  return words;
}

const TOOL_TIER_WORDS_ZH: readonly string[] = Object.freeze(["", "铜", "钢", "金", "铱"]);

/**
 * One tile's structured tool block in words, or null under baseline silence.
 *
 * <p>
 * The Mod publishes the fact (the tool category its own `tool:` claim or the clump's native switch demands, the minimum
 * tier, and why the pack cannot answer it); the tool names come from `TOOL_NAMES_ZH`, the one vocabulary every other
 * tool sentence reads. A tile the player can clear says nothing here.
 * </p>
 */
function tileToolBlockWord(row: TileAreaRow): string | null {
  const block = row.toolBlock;
  if (block === null || block === undefined) return null;
  const name = TOOL_NAMES_ZH[block.toolWord] ?? block.toolWord;
  const tier = block.requiredUpgrade > 0 ? (TOOL_TIER_WORDS_ZH[block.requiredUpgrade] ?? "") : "";
  const required = tier.length > 0 ? `${tier}${name}(${String(block.requiredUpgrade)}级)` : name;
  if (block.state === "being_upgraded")
    return block.daysLeft !== null && block.daysLeft > 0
      ? `需${required}，正在铁匠铺升级（还剩${String(block.daysLeft)}天）`
      : `需${required}，正在铁匠铺升级（可取回了）`;
  if (block.state === "upgrade_insufficient") return `需${required}，当前工具等级不够`;
  return `需${required}，当前没有`;
}

// ---------------------------------------------------------------------------------------------------------------
// THE 2D GRID: the shape of a rectangle, which a list of coordinates cannot state.
// ---------------------------------------------------------------------------------------------------------------
//
// A rectangle answer used to be a flat run of coordinates grouped by class - the same reading whether the tiles formed
// the band the day asked for or a strip with one rock in the middle of it. Measured `multiplayer-loop-1d1b05d0` (revision
// 403, three columns over twenty-one rows): the flat answer reported `泥地 32 · 土地 15 · 石地 1 · crop 15` for a patch with
// one untilled hole and one stone surface in it, and the run spent its last turns re-deriving by arithmetic which band
// existed inside it. So a rectangle inside the compact bound is drawn as a character grid first (see the standard's §5),
// with a legend derived from the classes that are actually in THIS rectangle.

const TILE_BARE_SOIL_CLASS = "bare_soil";
const TILE_HOED_CLASS = "hoed_ground";
const TILE_UNTILLABLE_SOIL_CLASS = "untillable_soil";
const TILE_CROP_DRY_CLASS = "crop_unwatered";
const TILE_CROP_WATERED_CLASS = "crop_watered";
const TILE_SURFACE_CLASS_PREFIX = "surface:";
const TILE_OCCUPANT_CLASS_PREFIX = "occupant:";

/**
 * The one class a tile belongs to in the grid, read off the row and nothing else.
 *
 * THE MOD'S VOCABULARY IS THE CLASS KEY: an occupied tile is its own `occupantKind` (with `crop` split on whether it was
 * watered), and a free tile is its own `surface` (`stone`, `wood`, `path`, `water` each keep their own class, because a
 * rock surface and a wooden floor are different ground and "not tillable land" is a bucket nobody can act on). The two
 * classes the row itself adds are the two states the row itself distinguishes: `hoed` is the tile a hoe has changed, and
 * bare `soil`/`dirt` the Hoe refuses is the exception the standard asks to be named.
 *
 * A CLASS THE HOST HAS NEVER MET THEREFORE ENTERS THE GRID BY ITSELF: a new Mod `occupantKind` or surface word becomes its
 * own symbol with no edit here, which is what keeps this from becoming a second vocabulary.
 */
function tileClassOf(row: TileAreaRow): string {
  if (row.occupantKind !== TILE_OCCUPANT_NONE) {
    if (row.occupantKind === "crop") return row.watered === true ? TILE_CROP_WATERED_CLASS : TILE_CROP_DRY_CLASS;
    return `${TILE_OCCUPANT_CLASS_PREFIX}${row.occupantKind}`;
  }
  if (row.hoed === true) return TILE_HOED_CLASS;
  if (row.surface === "soil" || row.surface === "dirt")
    return row.tillable === false ? TILE_UNTILLABLE_SOIL_CLASS : TILE_BARE_SOIL_CLASS;
  return `${TILE_SURFACE_CLASS_PREFIX}${row.surface}`;
}

/**
 * The symbols the high-frequency states keep, because a grid read at a glance is worth more than a uniform scheme.
 *
 * EVERY OTHER CLASS PRESENT GETS A SYMBOL FROM `TILE_GRID_SYMBOL_POOL` at render time, so this table is a list of
 * mnemonics and never a closed set of the classes a rectangle may carry.
 */
const TILE_GRID_MNEMONICS: Readonly<Record<string, string>> = Object.freeze({
  [TILE_BARE_SOIL_CLASS]: ".",
  [TILE_HOED_CLASS]: "o",
  [TILE_CROP_DRY_CLASS]: "+",
  [TILE_CROP_WATERED_CLASS]: "*",
  [TILE_UNTILLABLE_SOIL_CLASS]: "!",
  [`${TILE_SURFACE_CLASS_PREFIX}water`]: "~",
});

/** The characters left for the classes the mnemonics above do not cover, one per class, in this order. */
const TILE_GRID_SYMBOL_POOL = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";

/** A rectangle wider than this is a survey rather than a patch, and its shape is the detail block's arithmetic. */
const TILE_GRID_MAX_TILES = 100;

/** What the grid says in words: the class's own name, never a second spelling of it. */
function tileClassLabel(key: string, rows: readonly TileAreaRow[]): string {
  if (key === TILE_BARE_SOIL_CLASS) {
    const surfaces = [...new Set(rows.map((row) => row.surface))].sort();
    return `${surfaces.map(tileSurfaceWord).join("/")}(${TILE_PRESENCE_WORDS.tillable})`;
  }
  if (key === TILE_HOED_CLASS) return TILE_PRESENCE_WORDS.hoed;
  // THE PLANT'S NOUN IS THE FAMILY TABLE'S, so the legend and the crop rows of `<world-state>` call the crop the same
  // thing. `String(...)` rather than a second copy of the word: a table that lost it would print the gap at the model.
  if (key === TILE_CROP_DRY_CLASS)
    return `${String(TARGET_FAMILY_LABELS.cropTargets)}(${TILE_PRESENCE_WORDS.notWatered})`;
  if (key === TILE_CROP_WATERED_CLASS)
    return `${String(TARGET_FAMILY_LABELS.cropTargets)}(${TILE_PRESENCE_WORDS.watered})`;
  if (key === TILE_UNTILLABLE_SOIL_CLASS) return `${TILE_PRESENCE_WORDS.untillable}例外`;
  if (key.startsWith(TILE_SURFACE_CLASS_PREFIX)) return tileSurfaceWord(key.slice(TILE_SURFACE_CLASS_PREFIX.length));
  const occupantKind = key.slice(TILE_OCCUPANT_CLASS_PREFIX.length);
  if (occupantKind === HARDWOOD_STUMP_KIND) return HARDWOOD_STUMP_WORD;
  return occupantKind;
}

/** The words the class's own symbol already says, and which its detail line therefore must not repeat. */
function tileClassImpliedWords(key: string): readonly string[] {
  if (key === TILE_HOED_CLASS) return [TILE_PRESENCE_WORDS.hoed];
  if (key === TILE_CROP_DRY_CLASS) return [TILE_PRESENCE_WORDS.crop];
  if (key === TILE_CROP_WATERED_CLASS) return [TILE_PRESENCE_WORDS.crop, TILE_PRESENCE_WORDS.watered];
  return [];
}

/**
 * One tile's detail line: the facts its class symbol does not carry, and nothing else.
 *
 * THIS IS WHERE THE LAYERING IS DECIDED, not by a list of kinds somebody maintains. A tile whose line is its own
 * coordinate has nothing to add to the grid and is not printed; a tree's species, a crop's variety and stage, an
 * object's name, a building's name, or an exception like `不可锄` all survive here.
 */
function tileDetailText(row: TileAreaRow): string {
  const key = tileClassOf(row);
  const includeSurface = row.occupantKind !== TILE_OCCUPANT_NONE || key === TILE_UNTILLABLE_SOIL_CLASS;
  const implied = new Set(tileClassImpliedWords(key));
  return formatObservedEntry(
    tileCoordinate(row),
    tileRowWords(row, includeSurface).filter((word) => !implied.has(word)),
  );
}

/**
 * One class of the rectangle: its grid symbol, how many tiles it holds, and the detail lines it keeps below the grid.
 *
 * `detailed` is the per-class answer to "does the symbol say everything": true when at least one of its tiles carries a
 * fact the symbol cannot. A class that is not detailed is stated by the grid and the counts, so its coordinates are not
 * repeated sixty times.
 */
type TileClassBucket = Readonly<{
  key: string;
  symbol: string;
  label: string;
  count: number;
  detailed: boolean;
  entries: readonly string[];
  omitted: number;
}>;

/**
 * The rectangle's classes in the order its rows first mention them, each with its symbol and its detail lines.
 *
 * THE ORDER IS THE READING'S OWN: the rows arrive nearest-first (Chebyshev from her tile, then x, then y), so the legend
 * lists the state she is standing in first rather than a table's key order - the same rule the kind counts follow.
 */
function tileClassBuckets(rows: readonly TileAreaRow[], limit: number): readonly TileClassBucket[] {
  const order: string[] = [];
  const grouped = new Map<string, TileAreaRow[]>();
  for (const row of rows) {
    const key = tileClassOf(row);
    const list = grouped.get(key);
    if (list === undefined) {
      grouped.set(key, [row]);
      order.push(key);
    } else list.push(row);
  }
  const used = new Set<string>(Object.values(TILE_GRID_MNEMONICS));
  const buckets: TileClassBucket[] = [];
  for (const key of order) {
    const classRows = grouped.get(key) ?? [];
    let symbol = TILE_GRID_MNEMONICS[key];
    if (symbol === undefined) {
      symbol = [...TILE_GRID_SYMBOL_POOL].find((candidate) => !used.has(candidate)) ?? "?";
      used.add(symbol);
    }
    const shown = classRows.slice(0, limit);
    buckets.push(
      Object.freeze({
        key,
        symbol,
        label: tileClassLabel(key, classRows),
        count: classRows.length,
        detailed: classRows.some((row) => tileDetailText(row) !== tileCoordinate(row)),
        entries: Object.freeze(shown.map((row) => tileDetailText(row))),
        omitted: classRows.length - shown.length,
      }),
    );
  }
  return Object.freeze(buckets);
}

/**
 * One rectangle as characters, plus the legend that closes over every character it draws.
 *
 * THE GRID IS THE TILES ONLY. A person, a pet or a villager never takes a cell: a character there would hide the ground
 * and the crop under it and break the count the gate keeps, so the frame's occupants are the separate note below.
 */
export type TileGrid = Readonly<{
  x: number;
  y: number;
  w: number;
  h: number;
  /** One symbol per tile: `h` rows of `w`, row-major, in the rectangle's own coordinates. */
  cells: readonly (readonly string[])[];
  legend: readonly Readonly<{ symbol: string; label: string; classKey: string; count: number }>[];
}>;

/** The grid, or `null` when the rectangle's rows do not tile it and a character would therefore stand for nothing. */
function tileGridOf(
  buckets: readonly TileClassBucket[],
  rows: readonly TileAreaRow[],
  rectangle: SelectionRectangle,
): TileGrid | null {
  const symbolOf = new Map(buckets.map((bucket) => [bucket.key, bucket.symbol]));
  const byTile = new Map(rows.map((row) => [tileKey(row.x, row.y), row]));
  const cells: string[][] = [];
  for (let y = rectangle.y; y < rectangle.y + rectangle.h; y += 1) {
    const line: string[] = [];
    for (let x = rectangle.x; x < rectangle.x + rectangle.w; x += 1) {
      const row = byTile.get(tileKey(x, y));
      const symbol = row === undefined ? undefined : symbolOf.get(tileClassOf(row));
      if (symbol === undefined) return null;
      line.push(symbol);
    }
    cells.push(line);
  }
  return Object.freeze({
    x: rectangle.x,
    y: rectangle.y,
    w: rectangle.w,
    h: rectangle.h,
    cells: Object.freeze(cells.map((line) => Object.freeze(line))),
    legend: Object.freeze(
      buckets.map((bucket) =>
        Object.freeze({ symbol: bucket.symbol, label: bucket.label, classKey: bucket.key, count: bucket.count }),
      ),
    ),
  });
}

/**
 * The characters standing in the queried tiles, as one line's worth of entries, or nothing when the frame is empty.
 *
 * EVERY SOURCE IS ALREADY IN THE SNAPSHOT THE CALLER HOLDS: her own tile, `otherFarmers`, the two families that answer
 * for villagers (merged on `targetId`/`npcName`, because one villager is one person however many rows describe her) and
 * `petTargets`. A roster row only counts when it says she is on this map.
 *
 * A ROW'S ADDRESS IS NOT ITS NAME: no machine `targetId` and no `true`/`false` reaches this line - the rule every other
 * observation line follows - and a creature's own native type (`Cat`, `White Chicken`) is the only name it has.
 */
function inFrameCharacters(snapshot: Snapshot, named: ReadonlySet<string>): readonly string[] {
  const entries: string[] = [];
  const add = (identity: string, x: number, y: number, state: string | null): void => {
    if (!named.has(tileKey(x, y))) return;
    const at = `${identity} (${String(x)},${String(y)})`;
    entries.push(state === null ? at : `${at} ${state}`);
  };
  // HER FIRST: the note reads as a picture of who stands in the patch, and she is the one asking.
  add("自己", snapshot.tile.x, snapshot.tile.y, null);
  for (const farmer of snapshot.otherFarmers ?? [])
    add(`队友 ${farmer.name}`, farmer.x, farmer.y, FARMER_DOING_WORDS[farmer.doing]);
  const seen = new Set<string>();
  for (const npc of snapshot.npcRelationshipTargets ?? []) {
    seen.add(npc.targetId);
    seen.add(npc.npcName);
  }
  for (const npc of snapshot.npcRelationshipTargets ?? [])
    add(`村民 ${npc.npcName}`, npc.x, npc.y, npc.isSleeping ? "在睡" : null);
  for (const where of snapshot.villagerWhereabouts ?? []) {
    if (where.inCurrentLocation !== true) continue;
    if (seen.has(where.targetId) || seen.has(where.npcName)) continue;
    seen.add(where.targetId);
    seen.add(where.npcName);
    // The roster carries where she is and nothing about what she is doing: a villager the relationship family never
    // published has no state to state, and guessing one would be this line's invention rather than the Mod's fact.
    add(`村民 ${where.displayName || where.npcName}`, where.x, where.y, null);
  }
  for (const pet of snapshot.petTargets ?? [])
    add(`${pet.kind === "pet" ? "宠物" : "牲畜"} ${pet.type}`, pet.x, pet.y, pet.stationary ? "停着" : "在走");
  return Object.freeze(entries);
}

/** The legend line and the grid's own lines: a column axis, then one line per y with its label. */
function renderTileGrid(grid: TileGrid): readonly string[] {
  const columns = Array.from({ length: grid.w }, (_unused, index) => String(grid.x + index));
  const cellWidth = Math.max(1, ...columns.map((label) => label.length));
  const yWidth = Math.max(...grid.cells.map((_unused, index) => String(grid.y + index).length));
  const lines: string[] = [
    `图例：${grid.legend.map((entry) => `${entry.symbol} ${entry.label}`).join(" · ")}`,
    `${" ".repeat(yWidth + 2)}${columns.map((label) => label.padStart(cellWidth)).join(" ")}`.trimEnd(),
  ];
  grid.cells.forEach((line, index) => {
    const y = String(grid.y + index).padStart(yWidth);
    lines.push(`${y}: ${line.map((symbol) => symbol.padEnd(cellWidth)).join(" ")}`.trimEnd());
  });
  return lines;
}

/**
 * The rows one rectangle read answered, counted per `occupantKind` - the selection answer in its tile row type.
 *
 * ORDER is the module's own: Chebyshev distance from her tile, then x, then y, so the nearest tile of the strip is the
 * one she reaches first - and the kinds come in the order those ordered rows first mention them, so the answer is a
 * reading of the strip rather than of a table's key order.
 *
 * THE THREE ZEROES ARE PER TILE HERE, which is what reading buys: a named tile whose row says `occupantKind: none` is
 * MEASURED AND EMPTY; a named tile the answer carries no row for is UNREADABLE and is named; and an answer that read
 * none of the rectangle is NOT MEASURED rather than empty.
 */
export function selectTileAreaRows(
  result: Readonly<TileAreaResult>,
  selection: ObservationSelection,
  limit: number,
  actor: Readonly<{ x: number; y: number }> | undefined,
  snapshot?: Snapshot,
): TileSelectionAnswer {
  const named = namedSelectionTiles(selection);
  const readableActor = actor !== undefined && Number.isFinite(actor.x) && Number.isFinite(actor.y);
  const distance = (tile: Readonly<{ x: number; y: number }>): number =>
    readableActor ? discoveryDistance(actor, tile) : 0;
  const ordered = (result.rows ?? [])
    .filter((row) => named.has(tileKey(row.x, row.y)))
    .sort((left, right) => distance(left) - distance(right) || left.x - right.x || left.y - right.y);

  const rowsOfKind = new Map<string, TileAreaRow[]>();
  for (const row of ordered) {
    const existing = rowsOfKind.get(row.occupantKind);
    if (existing === undefined) rowsOfKind.set(row.occupantKind, [row]);
    else existing.push(row);
  }
  const kinds: SelectedKind<TileAreaRow>[] = [];
  for (const [kind, rows] of rowsOfKind) {
    const shown = rows.slice(0, limit);
    kinds.push(
      Object.freeze({
        kind,
        // The kind IS the word the row carries, so nothing here maps one vocabulary onto another.
        label: kind,
        count: rows.length,
        shown: Object.freeze(shown.map((row) => Object.freeze(row))),
        omitted: rows.reduce((total, _row, index) => total + (index < shown.length ? 0 : 1), 0),
        unplaced: 0,
        published: rows.length,
        // Every row here was READ: the Mod answered about this tile, so a kind it carries is measured.
        coverage: "measured" as const,
      }),
    );
  }

  const byTile = new Map(ordered.map((row) => [tileKey(row.x, row.y), row]));
  const unreadableNamed: string[] = [];
  let withRows = 0;
  let empty = 0;
  let unreadable = 0;
  for (const key of named) {
    const row = byTile.get(key);
    if (row === undefined) {
      unreadable += 1;
      if (unreadableNamed.length < MAX_COUNTED_FAMILIES_NAMED) unreadableNamed.push(key.replace(",", "，"));
      continue;
    }
    if (row.occupantKind === TILE_OCCUPANT_NONE) empty += 1;
    else withRows += 1;
  }
  const tiles: SelectionTiles = Object.freeze({
    named: named.size,
    withRows,
    empty,
    unreadable,
    unreadableNamed: Object.freeze(unreadableNamed),
    kindOnlyConditions: 0,
  });
  const answer: TileSelectionAnswer = Object.freeze({
    rowType: "tile" as const,
    verdict: kinds.length > 0 ? "measured" : named.size > 0 ? "not_measured" : "empty",
    tiles,
    kinds: Object.freeze(kinds),
    kindsOutsideScope: 0,
    extent: Object.freeze({ x0: result.x, y0: result.y, x1: result.x + result.w - 1, y1: result.y + result.h - 1 }),
    spelling: selectionSpelling(selection, named.size),
    text: "",
  });
  // THE SHAPE IS DRAWN ONLY WHERE IT CAN BE TRUSTED: one rectangle, inside the compact bound, and every one of its tiles
  // read - a grid with a blank cell in it would be a picture of ground nobody looked at.
  const rectangle = selectionRectangle(selection);
  const buckets = tileClassBuckets(ordered, limit);
  const grid =
    rectangle !== null && unreadable === 0 && rectangle.w * rectangle.h <= TILE_GRID_MAX_TILES && ordered.length > 0
      ? tileGridOf(buckets, ordered, rectangle)
      : null;
  const characters = snapshot === undefined ? [] : inFrameCharacters(snapshot, named);
  const withGrid = grid === null ? answer : Object.freeze({ ...answer, grid });
  return Object.freeze({
    ...withGrid,
    text: renderTileAnswer(withGrid, result, buckets, grid, characters),
  });
}

/**
 * The model-facing block for a rectangle read: what was read, then its SHAPE, then who stands in it, then the detail.
 *
 * THE ORDER IS THE READING'S: the grid is what a person would be handed first, the `框内角色` note is drawn under it
 * because a character can never take a cell of it, and the counts and detail lines answer what a character cannot say.
 */
function renderTileAnswer(
  answer: TileSelectionAnswer,
  result: Readonly<TileAreaResult>,
  buckets: readonly TileClassBucket[],
  grid: TileGrid | null,
  characters: readonly string[],
): string {
  const lines: string[] = [];
  lines.push(
    `矩形（revision ${String(result.revision)}）：${String(result.w)}×${String(result.h)} = ${String(
      result.w * result.h,
    )} 格，一次读取，位置 ${result.locationDisplayName ?? result.location ?? "未命名"}。这些格是 Mod 逐格读出来的，不是已发布行拼出来的。`,
  );
  lines.push(
    `格子：${String(answer.tiles.withRows)} 格有东西 · ${String(answer.tiles.empty)} 格测过是空的 · ${String(
      answer.tiles.unreadable,
    )} 格没读到${answer.tiles.unreadableNamed.length === 0 ? "" : `（${answer.tiles.unreadableNamed.join("、")}）`}`,
  );
  if (grid !== null) lines.push(...renderTileGrid(grid));
  // THE FRAME'S OCCUPANTS ARE A NOTE, NOT A CELL, and an empty frame says nothing at all rather than drawing a blank row.
  if (characters.length > 0) lines.push(`框内角色：${characters.join("；")}`);
  const total = answer.kinds.reduce((sum, kind) => sum + kind.count, 0);
  // A CLASS WHOSE SYMBOL ALREADY SAYS IT IS NOT REPEATED per tile; without a grid the list IS the answer, so every class
  // is expanded exactly as it always was.
  const printed = buckets.filter((bucket) => grid === null || bucket.detailed);
  const listed = printed.reduce((sum, bucket) => sum + bucket.entries.length, 0);
  if (total > 0) {
    const counts = buckets.map((bucket) => `${bucket.label} ${String(bucket.count)}`).join(" · ");
    lines.push(
      grid === null
        ? `这块里的格：${counts}（共 ${String(total)} 格；列出 ${String(listed)} 格，其余 ${String(
            total - listed,
          )} 格未列出）`
        : `这块里的格：${counts}（共 ${String(total)} 格；网格逐格给出位置，细目列出 ${String(listed)} 格）`,
    );
  }
  for (const bucket of printed) {
    if (bucket.entries.length === 0) continue;
    lines.push(
      renderCategoryGroup(
        `${bucket.label} ${String(bucket.count)} 格：`,
        bucket.entries,
        bucket.omitted > 0 ? ` 其余 ${String(bucket.omitted)} 格未列出` : "",
      ),
    );
  }
  if (answer.tiles.unreadable > 0) lines.push("没读到的格子不是空的：那几格的 occupant 和 tillable 这次没有人回答。");
  const rows = result.rows ?? [];
  const observedCount = rows.length;
  if (observedCount > 0)
    lines.push(
      `以上全量 ${String(observedCount)} 格已写入本次 snapshot.observed（含 occupantKind、tillable、hoed、detail 等格级事实，不受 6 格半径限制）。`,
    );
  if (total === 0) lines.push(verdictSentence(answer));
  return lines.join("\n");
}

/**
 * Every way a rectangle answer disagrees with the rows it was built from. Empty means the construction holds.
 *
 * The recount reads the SAME rows the answer was built from, so a lost row, a kind that swallowed its neighbour's tile,
 * or a cap applied to the wrong list is a red gate naming the drifting kind rather than a number nobody can check.
 *
 * AND THE GRID IS RECOUNTED TOO, because a picture is where a lost tile would go unread: every character must be one the
 * legend declares, every symbol's cells must equal the rows of the class it stands for, and the cells must add up to the
 * rows. The count is taken from the cells themselves and never from the numbers beside them, which is what makes it a
 * check rather than a restatement.
 */
export function tileSelectionDisagreements(
  result: Readonly<TileAreaResult>,
  answer: TileSelectionAnswer,
): readonly string[] {
  const rows = result.rows ?? [];
  const read = new Set(rows.map((row) => tileKey(row.x, row.y)));
  const codes: string[] = [];
  for (const kind of answer.kinds) {
    const recount = rows.filter((row) => row.occupantKind === kind.kind).length;
    if (recount !== kind.count || kind.count !== kind.shown.length + kind.omitted)
      codes.push(selectionDisagreementCode(answer.spelling, kind.kind));
    if (kind.shown.some((row) => row.occupantKind !== kind.kind || !read.has(tileKey(row.x, row.y))))
      codes.push(`region_summary_includes_a_row_outside_the_selection:${answer.spelling}:${kind.kind}`);
  }
  if (answer.kinds.reduce((sum, kind) => sum + kind.count, 0) !== rows.length)
    codes.push(`region_rows_unaccounted:${answer.spelling}`);
  if (answer.tiles.named !== answer.tiles.withRows + answer.tiles.empty + answer.tiles.unreadable)
    codes.push(`region_tile_accounting_disagrees:${answer.spelling}`);
  if (answer.grid !== undefined) codes.push(...tileGridDisagreements(answer.spelling, rows, answer.grid));
  selectionGateCounters.observations += 1;
  selectionGateCounters.kinds += answer.kinds.length;
  selectionGateCounters.disagreements += codes.length;
  return Object.freeze(codes);
}

/**
 * The conservation check the grid owes the counts: symbols close over the legend, and cells equal rows.
 *
 * EVERY CODE NAMES THE DRIFTING MEMBER - the symbol, or the class it stands for - so a reader does not have to re-derive
 * the whole rectangle to find the one tile the picture lost.
 */
function tileGridDisagreements(spelling: string, rows: readonly TileAreaRow[], grid: TileGrid): readonly string[] {
  const codes: string[] = [];
  const symbolOfClass = new Map<string, string>();
  const symbols = new Set<string>();
  for (const entry of grid.legend) {
    if (symbols.has(entry.symbol)) codes.push(`tile_grid_legend_symbol_repeated:${spelling}:${entry.symbol}`);
    symbols.add(entry.symbol);
    if (symbolOfClass.has(entry.classKey)) codes.push(`tile_grid_class_has_two_symbols:${spelling}:${entry.classKey}`);
    symbolOfClass.set(entry.classKey, entry.symbol);
  }
  const cellsOf = new Map<string, number>();
  let cells = 0;
  for (const line of grid.cells)
    for (const symbol of line) {
      cells += 1;
      cellsOf.set(symbol, (cellsOf.get(symbol) ?? 0) + 1);
      if (!symbols.has(symbol)) codes.push(`tile_grid_character_not_in_legend:${spelling}:${symbol}`);
    }
  if (cells !== rows.length)
    codes.push(`tile_grid_tiles_unaccounted:${spelling}:${String(cells)}:${String(rows.length)}`);
  const rowCountOf = new Map<string, number>();
  for (const row of rows) {
    const key = tileClassOf(row);
    rowCountOf.set(key, (rowCountOf.get(key) ?? 0) + 1);
  }
  for (const [classKey, count] of rowCountOf) {
    if (!symbolOfClass.has(classKey)) codes.push(`tile_grid_class_missing_from_legend:${spelling}:${classKey}`);
    else if (cellsOf.get(symbolOfClass.get(classKey) ?? "") !== count)
      codes.push(`tile_grid_symbol_count_disagrees:${spelling}:${classKey}`);
  }
  for (const entry of grid.legend) {
    const counted = cellsOf.get(entry.symbol) ?? 0;
    if (counted !== entry.count)
      codes.push(
        `tile_grid_legend_count_disagrees:${spelling}:${entry.symbol}:${String(counted)}:${String(entry.count)}`,
      );
  }
  return codes;
}

/** The observation with every published row family removed, so a selection answer does not print the world twice. */
export function withoutRowFamilies(snapshot: Readonly<Record<string, unknown>>): Readonly<Record<string, unknown>> {
  const stripped: Record<string, unknown> = { ...snapshot };
  for (const family of Object.keys(TARGET_FAMILY_LABELS)) delete stripped[family];
  return Object.freeze(stripped);
}

// ---------------------------------------------------------------------------------------------------------------
// The gate: a summary that disagrees with the rows it carries is refused, not shipped.
// ---------------------------------------------------------------------------------------------------------------
//
// The population is every observation that carried a selection; the property is that each kind's stated count equals
// the rows the same answer carries plus the rows it says it counted and did not name, and that the named tiles add up.
// The recount below reads the SAME published rows the answer was built from, which is what makes a disagreement
// possible at all: a filter that drops a row, a cap applied to the wrong list, or a bucket that loses a tile shows up
// as a number that does not add up.

const selectionGateCounters = { observations: 0, kinds: 0, disagreements: 0 };

/** Operator evidence: `observations examined N · kinds K · disagreeing 0`. */
export function selectionGateReport(): string {
  return `observations examined ${String(selectionGateCounters.observations)} · kinds ${String(
    selectionGateCounters.kinds,
  )} · disagreeing ${String(selectionGateCounters.disagreements)}`;
}

/** Code for a summary that does not add up, spelling the selection and the kind that disagreed. */
export function selectionDisagreementCode(spelling: string, kind: string): string {
  return `region_summary_disagrees_with_the_rows:${spelling}:${kind}`;
}

/**
 * Every way `answer` disagrees with the published rows it was built from. Empty means the construction holds.
 *
 * Naming the drifting member is the point: a code says which kind, so the next reader does not have to re-derive the
 * whole selection to find the one row that went missing.
 */
export function selectionDisagreements(
  snapshot: Snapshot,
  selection: ObservationSelection,
  answer: FamilySelectionAnswer,
): readonly string[] {
  const named = namedSelectionTiles(selection);
  const admissions = new Map(
    answer.kinds.map((kind) => [
      kind.kind,
      (tile: Readonly<{ x: number; y: number }>): boolean =>
        named.has(tileKey(tile.x, tile.y)) ||
        selection.predicates.some((predicate) => predicateAdmitsRow(predicate, kind.kind, tile)),
    ]),
  );
  const codes: string[] = [];
  for (const kind of answer.kinds) {
    const family = (snapshot as unknown as Record<string, unknown>)[kind.kind];
    const value = Array.isArray(family) ? family : [];
    const placeable = placedTargetTiles(value, ROW_STATE_FIELDS[kind.kind], ROW_KIND_WORDS[kind.kind], kind.kind);
    const admits = admissions.get(kind.kind);
    const recount =
      admits === undefined
        ? 0
        : placeable.filter((tile) => admits(tile)).length +
          (selection.predicates.some((predicate) => predicateAdmitsUnplacedRow(predicate, kind.kind))
            ? value.length - placeable.length
            : 0);
    if (recount !== kind.count || kind.count !== kind.shown.length + kind.omitted)
      codes.push(selectionDisagreementCode(answer.spelling, kind.kind));
    if (admits !== undefined && kind.shown.some((row) => !admits(row)))
      codes.push(`region_summary_includes_a_row_outside_the_selection:${answer.spelling}:${kind.kind}`);
  }
  if (answer.tiles.named !== answer.tiles.withRows + answer.tiles.empty + answer.tiles.unreadable)
    codes.push(`region_tile_accounting_disagrees:${answer.spelling}`);
  selectionGateCounters.observations += 1;
  selectionGateCounters.kinds += answer.kinds.length;
  selectionGateCounters.disagreements += codes.length;
  return Object.freeze(codes);
}
