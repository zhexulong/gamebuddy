import assert from "node:assert/strict";
import test from "node:test";
import { formatBodyState } from "./game-world-vocabulary.js";
import { remedyForRefusal } from "./extensions/stardew/stardew-action-remedy.js";

test("an event-held ItemListMenu is a clearable body hold, not a dead-end event line", () => {
  const line = formatBodyState(
    {
      actionable: false,
      actorDispositionKind: "event",
      actorDispositionDetail: "ItemListMenu",
      actorDispositionActionOwned: false,
    },
    true,
  );
  assert.match(line, /持有: event\/ItemListMenu/u);
  assert.match(line, /可由指令接管: 是/u);
  assert.match(line, /下一步: 响应弹窗可解除/u);
});

test("the cutscene remedy names dismiss_modal when the event's lost-item list is mounted", () => {
  const remedy = remedyForRefusal(
    "cutscene_active",
    "held_by=cutscene_active;driver=cutscene;event_up=true;modal_type=ItemListMenu;dialogue_box=false;admissible_actions=dismiss_modal;can_move=false",
  );
  assert.equal(remedy?.action, "stardew_plan_work");
  assert.match(remedy?.guidance ?? "", /'dismiss_modal'/);
  assert.match(remedy?.guidance ?? "", /ItemListMenu|lost-item/);
});
