import "../tz.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { modelFamily, scopeKey } from "../../src/seal.ts";

test("the model family is read from 5.6 ids and still from 5.5 ids, which old ledger lines keep", () => {
  for (const v of ["5-6", "5-5"]) {
    assert.equal(modelFamily(`claude-opus-${v}`), "opus");
    assert.equal(modelFamily(`claude-sonnet-${v}`), "sonnet");
    assert.equal(scopeKey("review", `claude-opus-${v}`), "review/opus");
  }
});
