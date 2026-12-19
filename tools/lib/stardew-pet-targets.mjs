/** Live unpetted Pet targets the pet_animal contract accepts, before the standing-tile requirement. */
function liveUnpettedPetTargets(snapshot) {
  return (snapshot?.petTargets ?? []).filter(
    (target) =>
      typeof target?.targetId === "string" &&
      /^pet_[a-f0-9]{16}$/.test(target.targetId) &&
      Number.isInteger(target.x) &&
      Number.isInteger(target.y) &&
      typeof target.petType === "string" &&
      target.petType.length > 0 &&
      Number.isInteger(target.friendship) &&
      target.friendship >= 0 &&
      target.friendship <= 1000 &&
      target.pettedToday === false,
  );
}

/** Every live unpetted Pet target that is currently holding still. */
export function chooseStationaryUnpettedPetTargets(snapshot) {
  return liveUnpettedPetTargets(snapshot).filter((target) => target.stationary === true);
}
