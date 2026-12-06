export type CoordinatorGameWorld = Readonly<{ integrationId: string; saveId: string; worldId: string }>;

export type CoordinatorGameOwner = Readonly<{
  ownerToken: string;
  runtimeInstanceId: string;
  ownerPid: number;
  ownerProcessStartIdentity: string;
}>;

export type CoordinatorGameFacts = Readonly<{
  world: CoordinatorGameWorld;
  bindingDigest: string;
  owner: CoordinatorGameOwner;
}>;

export function validId(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(value);
}

export function sameAttemptOwner(left: CoordinatorGameOwner, right: CoordinatorGameOwner): boolean {
  return (
    left.ownerToken === right.ownerToken &&
    left.runtimeInstanceId === right.runtimeInstanceId &&
    left.ownerPid === right.ownerPid &&
    left.ownerProcessStartIdentity === right.ownerProcessStartIdentity
  );
}

export function validGameWorld(value: unknown): value is CoordinatorGameWorld {
  return (
    !!value &&
    typeof value === "object" &&
    Object.getPrototypeOf(value) === Object.prototype &&
    Object.keys(value).length === 3 &&
    validId((value as CoordinatorGameWorld).integrationId) &&
    validId((value as CoordinatorGameWorld).saveId) &&
    validId((value as CoordinatorGameWorld).worldId)
  );
}

export function validGameOwner(value: unknown): value is CoordinatorGameOwner {
  return (
    !!value &&
    typeof value === "object" &&
    Object.getPrototypeOf(value) === Object.prototype &&
    Object.keys(value).length === 4 &&
    validId((value as CoordinatorGameOwner).ownerToken) &&
    validId((value as CoordinatorGameOwner).runtimeInstanceId) &&
    Number.isSafeInteger((value as CoordinatorGameOwner).ownerPid) &&
    (value as CoordinatorGameOwner).ownerPid > 0 &&
    validId((value as CoordinatorGameOwner).ownerProcessStartIdentity)
  );
}

export function freezeWorld(value: CoordinatorGameWorld): CoordinatorGameWorld {
  return Object.freeze({ integrationId: value.integrationId, saveId: value.saveId, worldId: value.worldId });
}

export function freezeOwner(value: CoordinatorGameOwner): CoordinatorGameOwner {
  return Object.freeze({
    ownerToken: value.ownerToken,
    runtimeInstanceId: value.runtimeInstanceId,
    ownerPid: value.ownerPid,
    ownerProcessStartIdentity: value.ownerProcessStartIdentity,
  });
}

export function freezeFacts(value: CoordinatorGameFacts): CoordinatorGameFacts {
  return Object.freeze({
    world: freezeWorld(value.world),
    bindingDigest: value.bindingDigest,
    owner: freezeOwner(value.owner),
  });
}
