import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { L, append, must, skip, stateJson, tmp, writeLedger } from "../helpers.ts";

const Q = (item: string) => ({ item, kind: "decision", title: "legacy question", place: "chat", minutes: 1 });

function legacyDir() {
  const d = tmp();
  writeLedger(d, [
    L(60, "GoalAdded", { goal: "G1" }, true),
    L(59, "TaskAdded", { task: "G1.A", goal: "G1" }, true),
    L(58, "TaskWaiting", { task: "G1.A extra", on: "legacy free text wait" }, true),
    L(57, "OwnerItemQueued", Q("I7-extra"), true),
    L(56, "OwnerItemQueued", Q("M2"), true),
    L(55, "OwnerItemSent", { item: "I7-extra" }, true),
    L(54, "OwnerItemSent", { item: "M2" }, true),
  ]);
  return d;
}

describe("T9 legacy ids stay answerable", { skip }, () => {
  it("answers, answers via the backend, and withdraws legacy-id items", () => {
    const d = legacyDir();
    const cmd = must(d, "CmdAnswer", { item: "M2", choice: "A", owner_words: "A please" }, "lead");
    assert.equal(append(d, "OwnerItemAnswered", { item: "M2", choice: "A", cmd_ts: cmd.ts }).code, 0);
    assert.equal(append(d, "OwnerItemWithdrawn", { item: "I7-extra" }).code, 0);
    const state = stateJson(d);
    assert.equal(state.items["M2"].state, "answered");
    assert.equal(state.items["I7-extra"].state, "withdrawn");
  });

  it("a decision note and a task event can name legacy ids", () => {
    const d = legacyDir();
    const rule = must(d, "CmdRule", { quoted: "pick the first" }, "lead");
    const adopted = must(d, "RuleAdopted", { quoted: "pick the first", cmd_ts: rule.ts });
    assert.equal(append(d, "Note", { kind: "decision", item: "M2", choice: "A", rule: adopted.ts }).code, 0);
    assert.equal(append(d, "TaskCancelled", { task: "G1.A extra" }).code, 0);
  });

  it("an id the ledger never held is still rejected, naming the field", () => {
    const d = legacyDir();
    const r = append(d, "OwnerItemWithdrawn", { item: "M99" });
    assert.equal(r.code, 2);
    assert.match(r.err, /d\.item: .*unknown legacy id/);
    assert.equal(append(d, "TaskCancelled", { task: "nope nope" }).code, 2);
  });

  it("new items and tasks must still match the format, even for a legacy id", () => {
    const d = legacyDir();
    assert.equal(append(d, "OwnerItemQueued", Q("M2")).code, 2);
    assert.equal(append(d, "OwnerItemQueued", Q("M3")).code, 2);
    assert.equal(append(d, "TaskAdded", { task: "G1.A extra", goal: "G1" }).code, 2);
  });

  it("a non-legacy (v:1) line does not open the door", () => {
    const d = tmp();
    writeLedger(d, [L(5, "OwnerItemQueued", Q("I1"))]);
    assert.equal(append(d, "OwnerItemWithdrawn", { item: "M2" }).code, 2);
  });
});
