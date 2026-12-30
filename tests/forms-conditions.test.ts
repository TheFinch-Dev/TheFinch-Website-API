import assert from "node:assert/strict";
import test from "node:test";
import { visibleByCondition } from "../src/features/forms/conditions.ts";

test("evaluates show and hide rules for choice values", () => {
  const rule = { fieldId: 1, operator: "is", value: "yes" };
  assert.equal(visibleByCondition({ actionType: "show", logicType: "all", rules: [rule] }, { "1": "yes" }), true);
  assert.equal(visibleByCondition({ actionType: "hide", logicType: "all", rules: [rule] }, { "1": "yes" }), false);
  assert.equal(visibleByCondition({ actionType: "show", logicType: "any", rules: [rule] }, { "1": ["yes", "other"] }), true);
});

test("fails closed for missing values, unsupported operators, and invalid numbers", () => {
  const condition = (operator: string) => ({ actionType: "show", logicType: "all", rules: [{ fieldId: 1, operator, value: "2" }] });
  assert.equal(visibleByCondition(condition("is"), {}), null);
  assert.equal(visibleByCondition(condition("unknown"), { "1": "2" }), null);
  assert.equal(visibleByCondition(condition(">"), { "1": "invalid" }), null);
  assert.equal(visibleByCondition(condition(">"), { "1": "3" }), true);
  assert.equal(visibleByCondition(null, {}), true);
});
