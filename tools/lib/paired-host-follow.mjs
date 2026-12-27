export const HOST_FOLLOW_CADENCE_GAME_MINUTES = 5;

export function hostFollowCadenceKey(hhmm) {
  const digits = Number(hhmm);
  if (!Number.isFinite(digits) || digits <= 0) return null;
  const hour = Math.trunc(digits / 100);
  const minute = Math.trunc(digits % 100);
  if (hour > 26 || minute >= 60) return null;
  return `host_follow_bucket_${String(Math.floor((hour * 60 + minute) / HOST_FOLLOW_CADENCE_GAME_MINUTES))}`;
}

export function normalizeFollowLocation(rawLocation) {
  if (typeof rawLocation !== "string") return null;
  const trimmed = rawLocation.trim();
  if (trimmed.length === 0) return null;
  return /^[A-Za-z0-9_]+$/u.test(trimmed) ? trimmed : null;
}

export function buildHostFollowStep(reading, hhmm) {
  if (process.env.GAMEBUDDY_PAIRED_HOST_FOLLOW !== "1") return null;
  const location = normalizeFollowLocation(reading?.locationId ?? reading?.location);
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

export function armPairedHostFollowCadence({
  armed,
  reading,
  hhmm,
  dayOf,
  hostPlayerScript,
  appendHostPlayerScript,
  milestoneStepPayload,
  timeline,
  now,
  startedAtMs,
}) {
  if (process.env.GAMEBUDDY_PAIRED_HOST_FOLLOW !== "1") return;
  const cadenceKey = hostFollowCadenceKey(hhmm);
  if (cadenceKey === null || armed.has(cadenceKey)) return;
  const followStep = buildHostFollowStep(reading, hhmm);
  if (followStep === null) return;
  armed.add(cadenceKey);
  const armedStep = appendHostPlayerScript(hostPlayerScript, [followStep]);
  timeline({
    atMs: now() - startedAtMs,
    type: "day_timeline",
    payload: milestoneStepPayload({ dayOf, atHhmm: hhmm, hhmm, armed: armedStep.ok, reason: armedStep.reason ?? null }),
  });
}
