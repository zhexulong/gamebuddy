type FactIdentityInput = Readonly<{
  eventId?: string | undefined;
  sourceEventId?: string | undefined;
  correlationId: string;
  occurredAtMs?: number | undefined;
  payload: unknown;
  revision: number;
}>;

/**
 * Where a reading sits in the world's own day: the game date and minute of it, as one ordinal.
 *
 * Within one save the clock only advances (`06:00 -> 26:00`), then day advances and clock restarts at `06:00`,
 * so the day is the monotone half and minute is the tie-break inside it.
 */
export function readingClockOrdinal(payload: unknown): number | undefined {
  if (payload === null || typeof payload !== "object") return undefined;
  const record = payload as Readonly<Record<string, unknown>>;
  const day = record.dayOfMonth;
  const season = record.seasonIndex;
  const year = record.year;
  const minutes = record.timeOfDay;
  if (
    typeof day !== "number" ||
    typeof season !== "number" ||
    typeof year !== "number" ||
    typeof minutes !== "number" ||
    !Number.isFinite(day) ||
    !Number.isFinite(season) ||
    !Number.isFinite(year) ||
    !Number.isFinite(minutes) ||
    day < 1 ||
    season < 0 ||
    year < 1 ||
    minutes < 0
  )
    return undefined;
  const absoluteDay = ((year - 1) * 4 + season) * 28 + (day - 1);
  return absoluteDay * 3000 + minutes;
}

/** Whether `next` describes an older world than `previous`, comparing game clock first and revision second. */
export function readingIsOlderThan(
  next: Readonly<{ payload: unknown; revision: number }>,
  previous: Readonly<{ payload: unknown; revision: number }>,
): boolean {
  const nextClock = readingClockOrdinal(next.payload);
  const previousClock = readingClockOrdinal(previous.payload);
  if (nextClock !== undefined && previousClock !== undefined && nextClock !== previousClock)
    return nextClock < previousClock;
  return next.revision < previous.revision;
}

/**
 * Canonical JSON serialization of a fact payload with keys ordered lexicographically at every depth,
 * excluding transient `tick` and `revision` fields so re-serialization or echo counters do not forge distinct facts.
 */
export function canonicalFactJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map((entry) => canonicalFactJson(entry)).join(",")}]`;
  const members: string[] = [];
  for (const key of Object.keys(value as Readonly<Record<string, unknown>>).sort()) {
    if (key === "tick" || key === "revision") continue;
    const member = (value as Readonly<Record<string, unknown>>)[key];
    if (member === undefined) continue;
    members.push(`${JSON.stringify(key)}:${canonicalFactJson(member)}`);
  }
  return `{${members.join(",")}}`;
}

/** What a fact tells the model, as a comparable canonical string excluding provenance ids and ticks. */
export function factContentIdentity(fact: FactIdentityInput): string {
  const {
    eventId: _eventId,
    sourceEventId: _sourceEventId,
    correlationId: _correlationId,
    occurredAtMs: _occurredAtMs,
    ...stable
  } = fact;
  return canonicalFactJson(stable);
}

/** What a snapshot reading says, as a comparable canonical string excluding tick and revision. */
export function readingContentIdentity(fact: Readonly<{ payload: unknown }>): string {
  return canonicalFactJson(fact.payload);
}
