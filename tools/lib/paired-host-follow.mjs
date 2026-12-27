const ZH_CN_CANONICAL_LOCATIONS = Object.freeze({
  农场: "Farm",
  巴士站: "BusStop",
  鹈鹕镇: "Town",
  铁匠: "Blacksmith",
  山: "Mountain",
  煤矿森林: "Forest",
  海滩: "Beach",
  星之果实餐吧: "Saloon",
});

export function normalizeFollowLocation(rawLocation) {
  if (typeof rawLocation !== "string") return null;
  const trimmed = rawLocation.trim();
  if (trimmed.length === 0) return null;
  if (Object.hasOwn(ZH_CN_CANONICAL_LOCATIONS, trimmed)) return ZH_CN_CANONICAL_LOCATIONS[trimmed];
  if (trimmed.endsWith("农场")) return "Farm";
  return /^[A-Za-z0-9_]+$/u.test(trimmed) ? trimmed : null;
}

export function buildHostFollowStep(reading, hhmm) {
  if (process.env.GAMEBUDDY_PAIRED_HOST_FOLLOW !== "1") return null;
  const location = normalizeFollowLocation(reading?.location);
  const x = reading?.tile?.x;
  const y = reading?.tile?.y;
  if (location === null || !Number.isFinite(x) || !Number.isFinite(y)) return null;
  return Object.freeze({
    stepId: `host_follow_${String(hhmm)}`,
    action: "walk_to_tile",
    location,
    x: Math.round(x) + 2,
    y: Math.round(y),
    nearby: true,
    optional: true,
  });
}
