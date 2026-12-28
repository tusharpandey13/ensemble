import "../tz.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { reduce } from "../../src/reduce.ts";
import { validateLine } from "../../src/events.ts";

const L = (ev: string, d: object) => JSON.stringify({ ts: "2026-12-28T10:00:00+05:30", by: "backend", ev, d, v: 1 });
const U1 = "aaaaaaaa-1111-4222-8333-444444444444";
const U2 = "11111111-2222-3333-4444-555555555555";

const owner = (d: object) => reduce([L("GoalAdded", { goal: "G8", text: "t" }), L("GoalOwnerSet", { goal: "G8", agent: "backend:G8", why: "w", ...d })]).prio.owners.G8;

test("typed agent_id is carried into state", () => {
  assert.equal(owner({ agent_id: U1 }).agent_id, U1);
  assert.equal(owner({ agent_id: U1 }).agent, "backend:G8");
});

test("note fallback resolves a full uuid; first one wins", () => {
  assert.equal(owner({ note: `seat ${U1} replaces ${U2}` }).agent_id, U1);
});

test("note fallback is anchored to a full uuid", () => {
  assert.equal(owner({ note: "id aaaaaaaa-1111-4222-8333-44444444444 short" }).agent_id, undefined);
  assert.equal(owner({ note: `x${U1}0` }).agent_id, undefined);
  assert.equal(owner({ note: "no id here" }).agent_id, undefined);
});

test("a role string never becomes an agent id", () => {
  const o = owner({});
  assert.equal(o.agent, "backend:G8");
  assert.equal(o.agent_id, undefined);
});

test("schema accepts agent_id and note, rejects a non-uuid agent_id", () => {
  const base = { goal: "G8", agent: "backend", why: "w", cmd_ts: "2026-12-28T10:00:00+05:30" };
  const ok = validateLine(JSON.parse(L("GoalOwnerSet", { ...base, agent_id: U1, note: "n" })));
  const bad = validateLine(JSON.parse(L("GoalOwnerSet", { ...base, agent_id: "backend:G8" })));
  assert.equal(ok, null);
  assert.notEqual(bad, null);
});
