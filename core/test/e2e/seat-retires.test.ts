// K1 `ens seat` and K4 `retires` on TaskAdded. Through the CLI, synthetic data only.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { L, LEAD, append, ens, skip, tmp } from "../helpers.ts";

const SEAT = "55555555-5555-4555-8555-555555555555";
const OLD = "66666666-6666-4666-8666-666666666666";
function raw(...lines: string[]): string {
  const d = tmp("seat");
  fs.writeFileSync(path.join(d, "ledger.jsonl"), lines.join("\n") + "\n");
  return d;
}
const seat = (d: string, ...a: string[]) => ens(d, ["seat", "--json", ...a]);

describe("ens seat", { skip }, () => {
  const d = raw(
    L(700, "GoalAdded", { goal: "G3" }),
    L(700, "GoalAdded", { goal: "G4" }),
    L(700, "GoalAdded", { goal: "G5" }),
    LEAD(699, "GoalOwnerSet", { goal: "G3", agent: "backend:G3", why: "w" }),
    L(690, "TaskAdded", { task: "G3.SEAT", goal: "G3" }),
    L(600, "TaskStarted", { task: "G3.SEAT", run: "r1", runner: "seat", agent: SEAT, brief: "b.md" }),
    L(300, "TaskAdded", { task: "G4.A", goal: "G4" }),
    L(200, "TaskStarted", { task: "G4.A", run: "r1", agent: OLD }),
  );
  it("all seats: open seat, fallback, and none", () => {
    const r = seat(d);
    assert.equal(r.code, 0, r.err);
    const rows = JSON.parse(r.out);
    assert.deepEqual(rows.map((x: any) => x.goal), ["G3", "G4", "G5"]);
    assert.deepEqual(rows[0], { goal: "G3", role: "backend:G3", agent: SEAT, run: "G3.SEAT/r1", status: "open", source: "seat" });
    assert.deepEqual(rows[1], { goal: "G4", role: "backend:G4", agent: OLD, run: null, status: "none", source: "fallback" });
    assert.deepEqual(rows[2], { goal: "G5", role: "backend:G5", agent: null, run: null, status: "none", source: "owner" });
  });
  it("by goal and by role", () => {
    assert.equal(JSON.parse(seat(d, "G4").out).length, 1);
    assert.equal(JSON.parse(seat(d, "backend:G3").out)[0].goal, "G3");
  });
  it("no match: exit 0 with []", () => {
    const r = seat(d, "G99");
    assert.equal(r.code, 0);
    assert.equal(r.out.trim(), "[]");
  });
  it("malformed argument: exit 2", () => {
    assert.equal(seat(d, "bad arg!").code, 2);
    assert.equal(seat(d, "G3", "G4").code, 2);
  });
  it("read-only: the ledger is unchanged", () => {
    const before = fs.readFileSync(path.join(d, "ledger.jsonl"), "utf8");
    seat(d);
    assert.equal(fs.readFileSync(path.join(d, "ledger.jsonl"), "utf8"), before);
  });
});

describe("retires_recording", { skip }, () => {
  const setup = (mode?: string) => {
    const dir = tmp("retires");
    if (mode !== undefined) fs.writeFileSync(path.join(dir, "ens.config.json"), JSON.stringify({ retires_recording: mode }));
    return dir;
  };
  const added = (dir: string) => fs.readFileSync(path.join(dir, "ledger.jsonl"), "utf8").split("\n").filter((l) => l.includes('"TaskAdded"')).length;
  it("default warn: written, stderr names the field", () => {
    const dir = setup();
    const r = append(dir, "TaskAdded", { task: "G1.T1", goal: "G1", title: "t" });
    assert.equal(r.code, 0, r.err);
    assert.match(r.err, /retires recording:.*no "retires"/);
    assert.equal(added(dir), 1);
  });
  it("enforce: missing is rejected; ids and none-reason pass", () => {
    const dir = setup("enforce");
    assert.equal(append(dir, "TaskAdded", { task: "G1.T1", goal: "G1" }).code, 2);
    assert.equal(append(dir, "TaskAdded", { task: "G1.T1", goal: "G1", retires: ["unit:x.timer"] }).code, 0);
    assert.equal(append(dir, "TaskAdded", { task: "G1.T2", goal: "G1", retires: "none: pure docs" }).code, 0);
  });
  it("a malformed value is refused", () => {
    const dir = setup("off");
    assert.notEqual(append(dir, "TaskAdded", { task: "G1.T1", goal: "G1", retires: "none" }).code, 0);
    assert.notEqual(append(dir, "TaskAdded", { task: "G1.T1", goal: "G1", retires: [1] }).code, 0);
  });
  it("off: no warning", () => {
    const r = append(setup("off"), "TaskAdded", { task: "G1.T1", goal: "G1" });
    assert.doesNotMatch(r.err, /retires recording/);
  });
  it("bad config value is refused", () => {
    assert.notEqual(append(setup("sometimes"), "TaskAdded", { task: "G1.T1", goal: "G1" }).code, 0);
  });
  it("ens check reports the weekly count on stderr only", () => {
    const dir = setup("off");
    append(dir, "TaskAdded", { task: "G1.T1", goal: "G1", retires: ["a", "b"] });
    append(dir, "TaskAdded", { task: "G1.T2", goal: "G1", retires: "none: docs" });
    append(dir, "TaskAdded", { task: "G1.T3", goal: "G1" });
    const r = ens(dir, ["check"]);
    assert.match(r.err, /retires, last 7 days: 3 tasks added, 2 mechanism ids retired, 1 "none", 1 not stated; net 0/);
    assert.doesNotMatch(r.out, /retires/);
  });
});
