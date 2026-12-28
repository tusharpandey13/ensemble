import "../tz.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { legacyIds, validateEvent } from "../../src/events.ts";

const lines = [
  JSON.stringify({ ts: "2026-12-01T09:00:00+05:30", by: "backend", ev: "OwnerItemQueued", d: { item: "M2" } }),
  JSON.stringify({ ts: "2026-12-01T09:01:00+05:30", by: "backend", ev: "TaskWaiting", d: { task: "G1.A extra", on: "x" } }),
  JSON.stringify({ ts: "2026-12-01T09:02:00+05:30", by: "backend", ev: "OwnerItemQueued", v: 1, d: { item: "I3" } }),
  "not json",
];
const known = () => legacyIds(lines);

test("legacyIds collects only legacy lines", () => {
  const k = known();
  assert.deepEqual([...k.item], ["M2"]);
  assert.deepEqual([...k.task], ["G1.A extra"]);
});

test("a referencing event accepts a held legacy id; others and creators do not", () => {
  assert.equal(validateEvent("backend", "OwnerItemWithdrawn", { item: "M2" }, false, known), null);
  assert.equal(validateEvent("lead", "CmdAnswer", { item: "M2", choice: "A", owner_words: "a" }, false, known), null);
  assert.equal(validateEvent("backend", "TaskCancelled", { task: "G1.A extra" }, false, known), null);
  assert.match(validateEvent("backend", "OwnerItemWithdrawn", { item: "M9" }, false, known)!, /d\.item: .*unknown legacy id/);
  assert.match(validateEvent("backend", "OwnerItemWithdrawn", { item: "M2" }) ?? "", /d\.item/);
  assert.match(validateEvent("backend", "TaskAdded", { task: "G1.A extra", goal: "G1" }, false, known)!, /d\.task/);
  assert.match(validateEvent("backend", "OwnerItemQueued", { item: "M2", kind: "decision", title: "t", place: "p", minutes: 1 }, false, known)!, /d\.item/);
});

test("an item named only by a legacy line (never queued) counts, and v lines naming it are not bad lines", async () => {
  const { reduce } = await import("../../src/reduce.ts");
  const sent = JSON.stringify({ ts: "2026-12-01T09:00:00+05:30", by: "backend", ev: "OwnerItemSent", d: { item: "I14-x" } });
  const wd = JSON.stringify({ ts: "2026-12-01T09:05:00+05:30", by: "backend", ev: "OwnerItemWithdrawn", v: 1, d: { item: "I14-x" } });
  const s = reduce([sent, wd]);
  assert.equal(s.bad.filter((b) => !b.legacy).length, 0);
  assert.equal(s.items["I14-x"].state, "withdrawn");
});
