import type { CompanionThinkingLevel } from "../model-thinking-levels.generated.js";

/**
 * Host-owned provider and model catalog for the player-facing dialogue role
 * (design/28 §1 and §5.1).
 *
 * The browser may only select an entry of this catalog. Exactly one entry is
 * the endpoint escape hatch: it is a catalog entry like any other, passes the
 * same validation and appears in the same list, but the player supplies its
 * base URL and the API shape that endpoint speaks. Every other entry pins the
 * endpoint and the API shape itself, so no route can accept an arbitrary
 * endpoint for them.
 *
 * The model id is the player's in every entry the player configures, including
 * the pinned ones. `allowedPlayerModels` is not a gate, and for an endpoint this
 * product does not run it is empty: an id could only be published there by
 * guessing at what someone else's service serves, and a guess that misses is
 * read by the player as "my key is invalid". A player types any id, and the
 * Host-owned probe against the endpoint's own `/models` - not this list - decides
 * whether it is offered. Only the operator's own gateway, whose ids are ours,
 * states a model.
 */

/**
 * The exact `api` shapes Pi's own chat adapters register, in the one Host-side copy of
 * that list. The value is written verbatim into the `models.json` provider entry's `api`
 * field, so a shape Pi cannot speak must never be admitted: a typo here would hand the Pi
 * runtime an API id it has no adapter for. The escape hatch is the only caller that gets
 * to pick one; every other catalog entry pins its own.
 *
 * Authority: `@earendil-works/pi-ai`'s runtime registry (the ids it actually builds
 * adapters for, `BUILTIN_APIS`) and its `KnownApi` union. Both are in the installed
 * package, and `provider-catalog.test.ts` asserts this list equals that registry, so a
 * shape added or removed upstream fails a test instead of silently going missing here.
 */
export const TAVERN_PI_API_SHAPES = Object.freeze([
  "anthropic-messages",
  "azure-openai-responses",
  "openai-completions",
  "openai-responses",
  "openai-codex-responses",
  "google-generative-ai",
  "google-vertex",
  "bedrock-converse-stream",
  "mistral-conversations",
  "pi-messages",
] as const);

/** Pi API shape a provider entry contributes to `models.json`. */
export type TavernPiApi = (typeof TAVERN_PI_API_SHAPES)[number];

/** True when `value` is exactly one API shape Pi's provider entry may carry. */
export function isTavernPiApi(value: unknown): value is TavernPiApi {
  return typeof value === "string" && (TAVERN_PI_API_SHAPES as readonly string[]).includes(value);
}

/**
 * The reasoning dialect one model speaks through an `openai-completions`
 * provider entry. It is the model's own declared property and is never inferred
 * from its name: `deepseek` collapses every requested effort onto the
 * provider's `none|low|high|max` vocabulary and returns the assistant's
 * reasoning content, while `native` forwards Pi's own level names unchanged.
 * A model the catalog does not describe keeps `native` (design/28 §2.3.1).
 */
export type TavernModelReasoningDialect = "deepseek" | "native";

/** The one catalog entry whose endpoint the player supplies (design/28 §1). */
export const TAVERN_ESCAPE_HATCH_PROVIDER_ID = "gamebuddy-openai-compatible" as const;
/** Pi provider id of the operator-managed environment connection (design/28 §5.2). */
export const TAVERN_ENVIRONMENT_PROVIDER_ID = "cpa-oai" as const;
export const TAVERN_ENVIRONMENT_VARIABLE = "CPA_OAI_API_KEY" as const;
/**
 * The one environment switch that offers the operator's own gateway to a browser. It is a developer's
 * opt-in, never a player's default: this product ships no model endpoint, so a player who has
 * configured nothing has nothing to send to and must be told to bring their own connection.
 */
export const TAVERN_OPERATOR_GATEWAY_ENV = "GAMEBUDDY_OPERATOR_GATEWAY";

/**
 * The default address of the operator's own gateway, and only a default.
 *
 * The gateway is OURS - a cliproxyapi instance on the operator's own machine - so where it listens is
 * configuration, not a fact this source tree may freeze: a second spelling of it elsewhere is how the probe and
 * the Agent runtime end up talking to two different gateways. `TAVERN_OPERATOR_GATEWAY_ENV` decides WHO may be
 * offered the entry; `TAVERN_OPERATOR_GATEWAY_BASE_URL_ENV` decides WHERE it points.
 */
export const DEFAULT_OPERATOR_GATEWAY_BASE_URL = "http://127.0.0.1:8317/v1";

/**
 * The one switch that moves the operator's gateway off its default address.
 *
 * It is read once, when this module is loaded, so the probe, the catalog's own entry and every runtime that writes
 * Pi's provider entry cannot disagree about which gateway this process talks to. An empty value falls back to the
 * default; a value that is not a plain http(s) URL is refused rather than guessed at.
 */
export const TAVERN_OPERATOR_GATEWAY_BASE_URL_ENV = "GAMEBUDDY_OPERATOR_GATEWAY_BASE_URL";

/**
 * The endpoint a configured gateway base URL resolves to: the override, or the default when none is configured.
 *
 * A trailing slash is trimmed because every request path is appended to this value and the catalog's own pinned
 * endpoints carry none. Credentials, a query and a fragment are refused: this is an endpoint, and a URL that
 * smuggles one of those into it is a configuration error, not a variant spelling.
 */
export function resolveOperatorGatewayBaseUrl(environment: Readonly<Record<string, string | undefined>>): string {
  const configured = environment[TAVERN_OPERATOR_GATEWAY_BASE_URL_ENV]?.trim() ?? "";
  if (configured === "") return DEFAULT_OPERATOR_GATEWAY_BASE_URL;
  let parsed: URL;
  try {
    parsed = new URL(configured);
  } catch {
    throw new Error(
      `operator_gateway_base_url_invalid: ${TAVERN_OPERATOR_GATEWAY_BASE_URL_ENV} is not an absolute URL`,
    );
  }
  if (
    (parsed.protocol !== "http:" && parsed.protocol !== "https:") ||
    parsed.username !== "" ||
    parsed.password !== "" ||
    parsed.search !== "" ||
    parsed.hash !== ""
  ) {
    throw new Error(
      `operator_gateway_base_url_invalid: ${TAVERN_OPERATOR_GATEWAY_BASE_URL_ENV} must be a plain http(s) base URL ` +
        "with no credentials, query or fragment",
    );
  }
  return configured.replace(/\/+$/u, "");
}

/**
 * The endpoint the operator's gateway entry resolves to in this process.
 *
 * Resolved exactly once, at module load. The catalog entry below is the single authority for the address; this is
 * the fail-closed read every other module uses instead of spelling it again.
 */
const OPERATOR_GATEWAY_BASE_URL = resolveOperatorGatewayBaseUrl(process.env);
const OPERATOR_GATEWAY_HOST = (() => {
  try {
    return new URL(OPERATOR_GATEWAY_BASE_URL).host || OPERATOR_GATEWAY_BASE_URL;
  } catch {
    return OPERATOR_GATEWAY_BASE_URL;
  }
})();

/**
 * The complete set of player-fillable setup fields. It is a closed allowlist:
 * no script, header, provider payload or free-form configuration field exists.
 */
export type TavernProviderSetupFieldId = "apiKey" | "apiKeyRequired" | "apiShape" | "baseUrl" | "modelId";

export type TavernCatalogModel = Readonly<{
  modelId: string;
  modelLabel: string;
  /** Thinking levels this exact model advertises to the provider. */
  allowedThinkingLevels: readonly CompanionThinkingLevel[];
  defaultThinkingLevel: CompanionThinkingLevel;
  /** The reasoning dialect this exact model speaks (see above). */
  reasoningDialect: TavernModelReasoningDialect;
  /**
   * The context window this model actually has, when the catalog knows it.
   *
   * The product has to declare *some* window to Pi and to the fold policy, and both ways of getting it wrong are real: the
   * endpoint's `/models` reply carries no window on OpenAI or DeepSeek (only OpenRouter does), and Pi refuses every request
   * when the declared window is zero. A per-model number is the honest middle - a known model states its own, and a model the
   * catalog does not know falls back to a conservative constant rather than to a million.
   */
  contextWindow?: number;
  /**
   * What this model costs per million tokens, when the catalog states it.
   *
   * Pi computes `usage.cost` from exactly these four numbers (`calculateCost` in `@earendil-works/pi-ai`), and an entry it
   * cannot price is billed at zero rather than left blank - so a wrong rate is not untidy, it is a wrong cost on every
   * recorded turn and on every spend reading taken from one. That is why the rate lives here, on the model this Host sells,
   * instead of in whatever builder happens to serialize it: `deepseek-v4.1-flash` is described by five entries in Pi's own
   * catalog at three different rates, so no single upstream number is "the" price and choosing one at serialization time is
   * a choice no reader can see.
   *
   * A model this Host does not price states no rate at all, rather than borrowing a neighbour's.
   *
   * The numbers are a DECLARATION of what the model costs, not a measurement of what the endpoint billed. The operator's
   * gateway is a configurable address and nothing in this process can read its billing, so the declared rate below is the
   * upstream's published rate for this exact model id - the operator's own reading to correct when the gateway's invoice
   * says otherwise.
   */
  cost?: TavernModelCost;
}>;

/**
 * A model's price per million tokens, in the currency its provider bills in.
 *
 * Four numbers and nothing else, because those are the four Pi multiplies token counts by; a tier table or a per-request
 * fee would have to be modelled here before this Host could declare one.
 */
export type TavernModelCost = Readonly<{
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}>;

export type TavernCatalogProvider = Readonly<{
  providerId: string;
  label: string;
  /** Pi provider id this entry configures in the provider store. */
  piProviderId: string;
  /** Host-owned API shape, or null only for the escape hatch, whose record supplies it. */
  piApi: TavernPiApi | null;
  /** Fixed Host-owned endpoint, or null only for the escape hatch. */
  baseUrl: string | null;
  /** Environment-provided credential: never stored, read back or edited. */
  environmentVariable: string | null;
  setupFields: readonly TavernProviderSetupFieldId[];
  /**
   * The models this Host may state for this entry, and nothing else. It is empty for every endpoint
   * this product does not run: those ids are not ours to know, and publishing a guess makes the
   * endpoint's honest `not_found` read as a broken key. There, the endpoint's own `/models` reply -
   * which the probe already reads - is the list, beside whatever the player types.
   */
  allowedPlayerModels: readonly TavernCatalogModel[];
  /**
   * Ids this Host DOCUMENTS for the entry's endpoint, as a suggestion only.
   *
   * `allowedPlayerModels` above cannot hold these: an entry there is a model this Host states, and
   * for an endpoint we do not run it has no such fact to state. But a first run needs somewhere to
   * start: before any probe has run there is no listing, and a player who has just picked a provider
   * is otherwise asked to type a model id blind. These ids are the endpoint's own documentation, not
   * the endpoint's answer - nothing here was read from `/models`, none of it is verified, and the
   * probe remains the only authority on which of them actually answers. The panel renders them
   * labelled as suggestions, never as served ids, and never selects one on the player's behalf.
   */
  suggestedModelIds: readonly string[];
  /** True only for the single OpenAI-compatible escape hatch entry. */
  escapeHatch: boolean;
  /**
   * Whether the HOST-OWNED liveness probe authenticates its `GET /models` with
   * `Authorization: Bearer <key>`.
   *
   * This is the probe's own request shape, not the runtime's: the runtime's adapter
   * authenticates itself from the resolved `apiKey` (every adapter in pi-ai 1.0.0
   * requires that key and installs its own scheme — `x-api-key`, `api-key`, SigV4,
   * or the SDK's Bearer), which is also why the provider entry written for Pi never
   * carries an `authHeader` flag.
   *
   * It follows the entry's own `piApi`, because that is what the endpoint speaks: a
   * bearer-authenticated API shape (`openai-completions`, `openai-responses`) is
   * probed with a bearer token. `false` here means the probe sends NO credential at
   * all, which a real public endpoint answers with 401 - so the connection could
   * never reach `ready`. It is true wherever the entry pins a bearer shape, and
   * false only for a provider that authenticates some other way.
   */
  probeBearerAuth: boolean;
}>;

const defineModel = (
  modelId: string,
  modelLabel: string,
  allowedThinkingLevels: readonly CompanionThinkingLevel[],
  defaultThinkingLevel: CompanionThinkingLevel,
  reasoningDialect: TavernModelReasoningDialect,
  contextWindow: number,
  cost: TavernModelCost,
): TavernCatalogModel =>
  Object.freeze({
    modelId,
    modelLabel,
    allowedThinkingLevels: Object.freeze([...allowedThinkingLevels]),
    defaultThinkingLevel,
    reasoningDialect,
    contextWindow,
    cost: Object.freeze({ ...cost }),
  });

const defineProvider = (provider: TavernCatalogProvider): TavernCatalogProvider =>
  Object.freeze({
    ...provider,
    setupFields: Object.freeze([...provider.setupFields]),
    allowedPlayerModels: Object.freeze([...provider.allowedPlayerModels]),
    suggestedModelIds: Object.freeze([...provider.suggestedModelIds]),
  });

export const TAVERN_PROVIDER_CATALOG: readonly TavernCatalogProvider[] = Object.freeze([
  // The operator's own gateway. It is NOT a player's default and is not offered as a normal choice:
  // this product ships no model endpoint, so a player who has configured nothing has nowhere to
  // send. It stays in the catalogue because `catalogProvider()` must keep resolving it for the
  // records and the runtime provider block the operator's own machine already holds.
  // Its address is configuration (`TAVERN_OPERATOR_GATEWAY_BASE_URL_ENV`), resolved once above;
  // `operatorGatewayBaseUrl()` is how the rest of the Host reads it back.
  defineProvider({
    providerId: TAVERN_ENVIRONMENT_PROVIDER_ID,
    // What the player reads. This string is projected verbatim into the connection list, the provider
    // picker and the model chips (`projectProviders`/`projectRecord`), so it names the entry and
    // nothing else: that the entry is offered only under `TAVERN_OPERATOR_GATEWAY_ENV` is a fact about
    // reachability, and the switch - not a caveat on the player's screen - is where it is stated. What
    // the player needs to know about the entry itself (that this machine provides the endpoint and the
    // key, so there is nothing to type) is said in its own sentence beside the picker.
    label: `Local gateway (${OPERATOR_GATEWAY_HOST})`,
    piProviderId: TAVERN_ENVIRONMENT_PROVIDER_ID,
    piApi: "openai-completions",
    baseUrl: OPERATOR_GATEWAY_BASE_URL,
    environmentVariable: TAVERN_ENVIRONMENT_VARIABLE,
    setupFields: [],
    allowedPlayerModels: [
      defineModel("deepseek-v4.1-flash", "DeepSeek V4.1 Flash", ["low", "high", "max"], "high", "deepseek", 1_000_000, {
        // The upstream's published rate for THIS model id, per million tokens. It replaced 0.14 / 0.28 / 0.0028 / 0.14,
        // which are `deepseek-v4-flash`'s input and output rates - one model generation older - and a cache pair that no
        // catalog entry states at all (every entry for this id says `cacheWrite: 0`).
        input: 0.3,
        output: 1.2,
        cacheRead: 0.006,
        cacheWrite: 0,
      }),
    ],
    // The operator's gateway is the one entry whose ids this Host really states, so it needs no
    // documentation-only suggestion beside them.
    suggestedModelIds: [],
    escapeHatch: false,
    probeBearerAuth: true,
  }),
  defineProvider({
    providerId: "deepseek",
    label: "DeepSeek",
    piProviderId: "deepseek",
    piApi: "openai-completions",
    baseUrl: "https://api.deepseek.com",
    environmentVariable: null,
    setupFields: ["apiKey", "modelId"],
    // Empty on purpose: `deepseek-v4.1-flash` is this project's own gateway id, not one
    // `api.deepseek.com` serves, so listing it made the first probe answer `not_found` for a player
    // with a perfectly good key. The endpoint's `/models` reply is the list.
    allowedPlayerModels: [],
    // The two ids DeepSeek's own API documentation names, so a first run has a starting point while
    // no probe has run yet. Suggestions: `api.deepseek.com` decides whether either still answers.
    suggestedModelIds: ["deepseek-chat", "deepseek-reasoner"],
    escapeHatch: false,
    // `openai-completions` authenticates a request with a bearer token; without this the probe
    // sends no credential at all and a real endpoint answers 401.
    probeBearerAuth: true,
  }),
  defineProvider({
    providerId: "openai",
    label: "OpenAI",
    piProviderId: "openai",
    piApi: "openai-responses",
    baseUrl: "https://api.openai.com/v1",
    environmentVariable: null,
    setupFields: ["apiKey", "modelId"],
    // Same rule, same failure: these ids were the CPA gateway's, not OpenAI's.
    allowedPlayerModels: [],
    // Nothing documented here on purpose: OpenAI retires model ids on a schedule this source tree
    // cannot track, and a stale id would be a suggestion that costs the player a failed first test.
    // An empty list with the panel's stated reason is the honest first-run screen for this entry.
    suggestedModelIds: [],
    escapeHatch: false,
    // `openai-responses` authenticates a request with a bearer token; without this the probe sends
    // no credential at all and a real endpoint answers 401.
    probeBearerAuth: true,
  }),
  defineProvider({
    providerId: TAVERN_ESCAPE_HATCH_PROVIDER_ID,
    label: "OpenAI-compatible endpoint",
    piProviderId: TAVERN_ESCAPE_HATCH_PROVIDER_ID,
    piApi: null,
    baseUrl: null,
    environmentVariable: null,
    // The escape hatch relaxes where the endpoint lives and the API shape that
    // endpoint speaks — two facts about an endpoint the Host cannot know. The
    // model id is the player's in every entry they configure, not only here, and it
    // is the one entry where the credential requirement is theirs to state: a local
    // server needs no key at all, and a compatible gateway does.
    setupFields: ["baseUrl", "apiShape", "apiKey", "modelId", "apiKeyRequired"],
    allowedPlayerModels: [],
    // The endpoint is the player's, so no id can be documented for it.
    suggestedModelIds: [],
    escapeHatch: true,
    probeBearerAuth: true,
  }),
]);

export function catalogProvider(providerId: string): TavernCatalogProvider | null {
  return TAVERN_PROVIDER_CATALOG.find((entry) => entry.providerId === providerId) ?? null;
}

/**
 * The operator's gateway endpoint, read from the one entry that declares it.
 *
 * This exists so no other module has to spell the address: the probe, Pi's provider entry and the gameplay
 * sub-agent's own provider block all read this instead, and a configuration change moves all three at once. A
 * catalog that has lost the entry is a broken catalog, not a reason to fall back to a guess.
 */
export function operatorGatewayBaseUrl(): string {
  const provider = catalogProvider(TAVERN_ENVIRONMENT_PROVIDER_ID);
  if (provider === null || provider.baseUrl === null) throw new Error("operator_gateway_endpoint_missing");
  return provider.baseUrl;
}

/**
 * The entries a BROWSER may offer as a choice: bring-your-own-key only.
 *
 * This product ships no model endpoint, so the operator's gateway (whose endpoint and credential
 * both live on the operator's own machine) is not a channel a player could land on: one who has
 * configured nothing must be told to bring a connection, not handed one that does not exist on
 * their disk. The entry stays in `TAVERN_PROVIDER_CATALOG` so that `catalogProvider()` still
 * resolves the operator's own stored records and the runtime provider block, and so that a
 * developer can reach it at all - but reaching it is an explicit act (`GAMEBUDDY_OPERATOR_GATEWAY=1`)
 * and it is never a default. The switch is the whole of what marks it as a developer path: the entry's
 * `label` is the player's, because the player is who reads it.
 *
 * Read at projection time, not at module load: a process started without the switch must not be
 * able to publish it because some earlier importer cached the list.
 */
export function playerOfferedProviders(
  environment: Readonly<Record<string, string | undefined>> = process.env,
): readonly TavernCatalogProvider[] {
  const operatorOptedIn = environment[TAVERN_OPERATOR_GATEWAY_ENV] === "1";
  return Object.freeze(
    TAVERN_PROVIDER_CATALOG.filter((entry) => entry.providerId !== TAVERN_ENVIRONMENT_PROVIDER_ID || operatorOptedIn),
  );
}

export function catalogModel(provider: TavernCatalogProvider, modelId: string): TavernCatalogModel | null {
  return provider.allowedPlayerModels.find((model) => model.modelId === modelId) ?? null;
}

/**
 * The catalog entry that declares one model id, wherever in the catalog it lives.
 *
 * A model id is not scoped to the provider that offers it: the operator's gateway declares the ids its
 * own endpoint serves, and a player's BYOK id belongs to the endpoint they configured. Every reader
 * that asks what a MODEL is - its context window, the effort vocabulary it speaks - asks this, so a
 * declared fact is found wherever it is written down instead of only under the one entry that happens
 * to be the environment.
 *
 * `null` when no entry declares it, which is the ordinary answer for a player-typed id (design/28 §1:
 * the model id is the player's on every entry, and the endpoint's own `/models` reply is the list).
 * The caller then states that consequence rather than inventing a description.
 *
 * `catalog` is a parameter so a test can state a population the real catalog does not hold yet - the
 * same lever `playerOfferedProviders` takes for its environment.
 */
export function catalogModelById(
  modelId: string,
  catalog: readonly TavernCatalogProvider[] = TAVERN_PROVIDER_CATALOG,
): TavernCatalogModel | null {
  for (const provider of catalog) {
    const model = catalogModel(provider, modelId);
    if (model !== null) return model;
  }
  return null;
}

/**
 * True when this provider accepts a bounded player-supplied model id. Every provider the player
 * configures does: the Host's curated ids are a starting point, not the set of ids an endpoint may
 * serve, so a player who wants a model we did not list types its id and the probe decides whether
 * the endpoint actually offers it. Only the operator-managed environment entry does not - its
 * credential, endpoint and model are owned by the environment, not by the player.
 */
export function acceptsPlayerModel(provider: TavernCatalogProvider): boolean {
  return provider.setupFields.includes("modelId");
}

export function isAllowedThinkingLevel(model: TavernCatalogModel, level: string): boolean {
  return (model.allowedThinkingLevels as readonly string[]).includes(level);
}
