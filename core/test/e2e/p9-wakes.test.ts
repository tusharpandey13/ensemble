import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { ENS, L, LEAD, ens, skip, tmp } from "../helpers.ts";

// P9 T2: seat runs in the checks, the board and the wakes. Ledger lines are written straight to the file, so these
// tests do not depend on the append rules for seats (T1).
const SEAT = "55555555-5555-4555-8555-555555555555";
const NEW_SEAT = "66666666-6666-4666-8666-666666666666";
const ledgerOf = (d: string) => path.join(d, "ledger.jsonl");
function raw(...lines: string[]): string {
  const d = tmp("p9w");
  fs.writeFileSync(ledgerOf(d), lines.join("\n") + "\n");
  return d;
}
const wakesWith = (d: string, agents: object) => {
  const r = spawnSync(ENS, ["wakes", "--json", "--agents", "-"], { env: { ...process.env, ENS_DIR: d }, input: JSON.stringify(agents), encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  // Only the seat-lost wakes are under test; the goal's own no-outcome alarm (the fixture's GoalAdded is 11 h old) is not.
  const o = JSON.parse(r.stdout);
  return { ...o, wakes: o.wakes.filter((w: { kind: string }) => w.kind === "seat-lost") };
};

/** G3 with a running task of its own, an owner line, and a seat task whose r1 has been open for 10 hours. The backend wrote 1 minute ago. */
const base = () => [
  L(700, "GoalAdded", { goal: "G3" }),
  LEAD(699, "GoalOwnerSet", { goal: "G3", agent: "backend:G3", why: "w" }),
  L(690, "TaskAdded", { task: "G3.SEAT", goal: "G3" }),
  L(600, "TaskStarted", { task: "G3.SEAT", run: "r1", runner: "seat", agent: SEAT, brief: "brief.md" }),
  L(2, "TaskAdded", { task: "G3.A", goal: "G3", state: "running" }),
  L(1, "Note", { kind: "tick" }),
];

describe("P9 seat runs: checks, board and wakes", { skip }, () => {
  it("ens check: an open seat run for 10 h gives no open-run and no stale-backend", () => {
    const d = raw(...base());
    const r = ens(d, ["check", "--json"]);
    assert.ok(!/open-run|stale-backend/.test(r.out), r.out);
    assert.ok(!/G3\.SEAT/.test(r.out), r.out);
  });

  it("ens board: the seat is a row tagged seat, not running minutes", () => {
    const d = raw(...base());
    const r = ens(d, ["board"]);
    assert.equal(r.code, 0, r.err);
    assert.match(r.out, /G3\.SEAT\/r1 · seat/);
    assert.doesNotMatch(r.out, /G3\.SEAT\/r1 · running/);
  });

  it("ens wakes --agents -: an archived seat opens seat-lost to the leader; idle and closed open nothing", () => {
    const d = raw(...base());
    const o = wakesWith(d, { [SEAT]: "archived" });
    assert.equal(o.wakes.length, 1);
    const w = o.wakes[0];
    assert.equal(w.kind, "seat-lost");
    assert.equal(w.to, "leader");
    assert.equal(w.severity, "error");
    assert.equal(w.subject, "G3.SEAT/r1");
    assert.match(w.key, /^seat-lost:G3\.SEAT\/r1:[0-9a-f]{12}$/);
    assert.match(w.reason, /^seat G3\.SEAT\/r1 \(role backend:G3\): agent 55555555-.* is archived; start a new agent with the same ens\.role and ens\.state labels\. It writes RunLost for r1, then TaskStarted r2$/);
    assert.equal(wakesWith(d, { [SEAT]: "error" }).wakes[0].kind, "seat-lost");
    assert.deepEqual(wakesWith(d, { [SEAT]: "idle" }).wakes, []);
    assert.deepEqual(wakesWith(d, { [SEAT]: "closed" }).wakes, []);
  });

  it("the replacement (RunLost r1, then TaskStarted r2) clears seat-lost", () => {
    const d = raw(...base(),
      L(0.5, "RunLost", { task: "G3.SEAT", run: "r1" }),
      L(0.4, "TaskStarted", { task: "G3.SEAT", run: "r2", runner: "seat", agent: NEW_SEAT, brief: "brief.md" }));
    assert.deepEqual(wakesWith(d, { [SEAT]: "archived", [NEW_SEAT]: "running" }).wakes, []);
    // the new seat going away opens it again, for r2
    const o = wakesWith(d, { [SEAT]: "archived", [NEW_SEAT]: "archived" });
    assert.equal(o.wakes.length, 1);
    assert.equal(o.wakes[0].subject, "G3.SEAT/r2");
  });

  it("a wake for the seat's role carries the seat's agent and fallback false", () => {
    const d = raw(...base(), LEAD(3, "CmdFeedback", { goal: "G3", text: "x" }));
    const r = ens(d, ["wakes", "--json"]);
    assert.equal(r.code, 0, r.err);
    const w = JSON.parse(r.out).wakes.find((x: { kind: string }) => x.kind === "cmd");
    assert.equal(w.to, "backend:G3");
    assert.equal(w.agent, SEAT);
    assert.equal(w.fallback, false);
  });

  it("with no seat, the fallback is unchanged", () => {
    const d = raw(L(90, "GoalAdded", { goal: "G3" }), L(89, "TaskAdded", { task: "G3.A", goal: "G3" }),
      L(80, "TaskStarted", { task: "G3.A", run: "r1", agent: SEAT }), LEAD(3, "CmdFeedback", { goal: "G3", text: "x" }));
    const w = JSON.parse(ens(d, ["wakes", "--json"]).out).wakes.find((x: { kind: string }) => x.kind === "cmd");
    assert.equal(w.agent, SEAT);
    assert.equal(w.fallback, true);
  });
});
