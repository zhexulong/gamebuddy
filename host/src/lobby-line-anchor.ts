/** The one sentence a chat line uses to state where its speaker stood at receipt, or an empty string when absent. */
export function lobbyLineAnchorSentence(payload: Readonly<Record<string, unknown>>): string {
  const fields = [
    "speakerLocation",
    "anchorTile",
    "anchorFacing",
    "anchorFacingTile",
    "anchorTick",
    "sameLocationAsListener",
  ];
  if (!fields.some((field) => typeof payload[field] === "string")) return "";
  const absent = "not_measured";
  const read = (field: string): string | null => {
    const value = payload[field];
    return typeof value === "string" && value !== "" && value !== absent ? value : null;
  };
  const location = read("speakerLocation");
  const tile = read("anchorTile");
  const tick = read("anchorTick");
  if (location === null || tile === null) return "（发话位置未测）";
  const facingWords: Readonly<Record<string, string>> = { up: "北", right: "东", down: "南", left: "西" };
  const facing = read("anchorFacing");
  const facingTile = read("anchorFacingTile");
  const facingText =
    facing === null ? "" : ` 面朝${facingWords[facing] ?? facing}${facingTile === null ? "" : ` (${facingTile})`}`;
  const relation = payload.sameLocationAsListener === "false" ? "（与你不同图）" : "";
  return ` [发话位置${tick === null ? "" : `(tick ${tick})`}] 在 ${location} (${tile})${facingText}${relation}`;
}

/** The one text a lobby chat line renders into `PlayerInput.text`, speaker and receipt-time anchor together. */
export function lobbyChatInputText(
  named: string | null,
  rawText: string,
  payload: Readonly<Record<string, unknown>>,
): string {
  const prefix = named === null ? `有人对你说：${rawText}` : `玩家「${named}」在游戏聊天里对你说：${rawText}`;
  return `${prefix}${lobbyLineAnchorSentence(payload)}`;
}
