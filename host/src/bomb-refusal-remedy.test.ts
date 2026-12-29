import assert from "node:assert/strict";
import test from "node:test";
import { remedyForRefusal } from "./extensions/stardew/stardew-action-remedy.js";

test("a bomb refused for having no escape path says the bomb was not lit and names a next step", () => {
  const remedy = remedyForRefusal("bomb_no_escape_path", null);
  assert.equal(remedy?.action, "stardew_plan_work");
  assert.match(remedy?.guidance ?? "", /not lit|still in the pack/);
  assert.match(remedy?.guidance ?? "", /open ground|smaller explosive/);
});
