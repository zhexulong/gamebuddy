import assert from "node:assert/strict";
import test from "node:test";

import { createContractInputRules } from "./stardew-action-contract-inputs.mjs";

function collectedRules() {
  const failures = [];
  const rules = createContractInputRules({
    fail: (code, detail) => failures.push({ code, detail }),
    assertKeys: () => {},
  });
  return { rules, failures };
}

test("prototype-chain argument names are extra, never declared keys", () => {
  const prototypeNames = [
    "constructor",
    "toString",
    "__proto__",
    "hasOwnProperty",
    "valueOf",
    "isPrototypeOf",
    "propertyIsEnumerable",
    "toLocaleString",
    "__defineGetter__",
    "__defineSetter__",
    "__lookupGetter__",
    "__lookupSetter__",
  ];
  for (const name of prototypeNames) {
    const args = JSON.parse('{"x":1}');
    Object.defineProperty(args, name, {
      value: "injected",
      enumerable: true,
      configurable: true,
      writable: true,
    });
    const { rules, failures } = collectedRules();
    rules.validateArgs(args, { actionId: "probe_action", argumentSchema: { x: { type: "integer" } } });
    assert.equal(failures.length, 1, `${name} must be refused once`);
    assert.equal(failures[0].code, "contract_args_disagree_with_the_declaration");
    assert.ok(failures[0].detail.includes(`probe_action:extra:${name}:`), failures[0].detail);
  }

  const accepted = collectedRules();
  accepted.rules.validateArgs({ x: 1 }, { actionId: "probe_action", argumentSchema: { x: { type: "integer" } } });
  assert.deepEqual(accepted.failures, []);

  const wrongType = collectedRules();
  wrongType.rules.validateArgs({ x: "one" }, { actionId: "probe_action", argumentSchema: { x: { type: "integer" } } });
  assert.equal(wrongType.failures.length, 1);
  assert.match(wrongType.failures[0].detail, /probe_action:wrongtype:x/u);

  const missing = collectedRules();
  missing.rules.validateArgs({}, { actionId: "probe_action", argumentSchema: { x: { type: "integer" } } });
  assert.equal(missing.failures.length, 1);
  assert.match(missing.failures[0].detail, /probe_action:missing:x/u);
});

test("a declaration may still explicitly declare a prototype-named argument", () => {
  const { rules, failures } = collectedRules();
  const declared = JSON.parse('{"x":{"type":"integer"},"constructor":{"type":"string"}}');
  rules.validateArgs(JSON.parse('{"x":1,"constructor":"yes"}'), {
    actionId: "probe_action",
    argumentSchema: declared,
  });
  assert.deepEqual(failures, []);

  const omitted = collectedRules();
  omitted.rules.validateArgs({ x: 1 }, { actionId: "probe_action", argumentSchema: declared });
  assert.equal(omitted.failures.length, 1);
  assert.match(omitted.failures[0].detail, /probe_action:missing:constructor/u);
});
