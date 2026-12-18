// P1b: alarms, next-deadline, owner taps, programs of programs, through the CLI.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { append, ens, must, skip, tmp, wipe, writeLedger, L, LEAD, ago } from "../helpers.ts";

const rate = (min: number, g: string, r: number) => [LEAD(min, "CmdPriority", { goal: g, rate: r, why: "w" }), L(min - 0.01, "PrioritySet", { goal: g, rate: r, why: "w", cmd_ts: ago(min) })];
const cfg = (dir: string, roots: string[]) => fs.writeFileSync(path.join(dir, "ens.config.json"), JSON.stringify({ roots }));

describe("p1b owner tap and defaults", { skip }, () => {
  const q = { item: "I1", kind: "identity", title: "login", place: "the phone", minutes: 2 };
  it("enforce: a new item needs a class and kind decision is rejected; a default taken is a Note", () => {
    const d = tmp();
    fs.writeFileSync(path.join(d, "ens.config.json"), JSON.stringify({ prioritizer: "enforce" }));
    const r1 = append(d, "OwnerItemQueued", q);
    assert.equal(r1.code, 2);
    assert.match(r1.err, /class/);
    assert.equal(append(d, "OwnerItemQueued", { ...q, kind: "decision", class: "identity" }).code, 2);
    assert.equal(append(d, "OwnerItemQueued", { ...q, class: "identity", check: "ssh ok" }).code, 0);
    assert.equal(append(d, "Note", { kind: "decision", basis: "recommended", choice: "B", why: "cheaper" }).code, 0);
    assert.equal(append(d, "Note", { kind: "default-taken", choice: "C" }).code, 0);
    const b = fs.readFileSync(path.join(d, "BOARD.md"), "utf8");
    assert.match(b, /## DECIDED FOR YOU\n\n- default taken: B/);
  });
});

describe("p1b next-deadline and alarms through the CLI", { skip }, () => {
  it("next-deadline names when an alarm can first open; none with no goals", () => {
    const d = tmp();
    writeLedger(d, [L(60, "GoalAdded", { goal: "G1", text: "a" }), ...rate(59, "G1", 5)]);
    const r = ens(d, ["next-deadline"]);
    assert.equal(r.code, 0, r.err);
    assert.match(r.out, /^\d{4}-\d\d-\d\dT.* no-outcome opens on G1/);
    const j = JSON.parse(ens(d, ["next-deadline", "--json"]).out);
    assert.ok(j.at && j.why);
    const e = tmp();
    writeLedger(e, [L(60, "Note", { kind: "x" })]);
    assert.equal(ens(e, ["next-deadline"]).out.trim(), "none");
  });
  it("check reports no-outcome on a goal untouched for a day as an alarm, exit 0", () => {
    const d = tmp();
    writeLedger(d, [L(1500, "GoalAdded", { goal: "G1", text: "a" }), ...rate(1499, "G1", 5), L(1498, "TaskAdded", { task: "G1.T1", goal: "G1" }), L(1497, "TaskReady", { task: "G1.T1" })]);
    const r = ens(d, ["check"]);
    assert.match(r.out, /^alarm no-outcome G1 no outcome for 2[45]h/m);
    assert.doesNotMatch(r.out, /^error no-outcome/m, "an alarm is not an error (other errors, like the ready task nobody started, still set the exit code)");
  });
  it("an old ledger that never used the prioritizer sees none of it", () => {
    const d = tmp();
    writeLedger(d, [L(1500, "GoalAdded", { goal: "G1" }), L(1498, "TaskAdded", { task: "G1.T1", goal: "G1" }), L(1497, "TaskReady", { task: "G1.T1" })]);
    assert.doesNotMatch(ens(d, ["check"]).out, /no-outcome|top-share|owner-tap/);
  });
});

describe("p1b programs of programs", { skip }, () => {
  const setup = (subLines: string[]) => {
    const top = tmp("top");
    const sub = tmp("sub");
    writeLedger(sub, subLines);
    cfg(top, [sub]);
    writeLedger(top, [L(3000, "GoalAdded", { goal: "G1", kind: "program", ledger: fs.realpathSync(sub), text: "sesame" }), ...rate(2999, "G1", 8)]);
    return { top, sub };
  };
  it("rank shows the program line with its top goal; the sub-ledger's neglect carries up", () => {
    const { top } = setup([L(3000, "GoalAdded", { goal: "G1", text: "checkout" }), L(2400, "MilestoneSet", { goal: "G1", milestone: "M1", outcome: "o", check: "c" }), L(2000, "MilestoneReached", { goal: "G1", milestone: "M1", evidence: "e" })]);
    const r = ens(top, ["rank"]);
    assert.equal(r.code, 0, r.err);
    assert.match(r.out, /\[prog\] sesame \| top G1 checkout, no outcome 33h/);
    const rank = JSON.parse(ens(top, ["rank", "--json"]).out);
    assert.ok(Math.abs(rank.ranked[0].neglect_h - 33.3) < 0.5, String(rank.ranked[0].neglect_h));
    const f = ens(top, ["focus", "--agent", "leader"]);
    assert.match(f.out, /G1.*\[prog\]/);
    assert.ok(f.out.trim().split("\n").length <= 6);
  });
  it("check: no-outcome on the program goal from the sub-ledger", () => {
    const { top } = setup([L(3000, "GoalAdded", { goal: "G1", text: "checkout" })]);
    assert.match(ens(top, ["check"]).out, /alarm no-outcome G1 no outcome for 50h/);
  });
  it("an unreadable sub-ledger opens program-unreadable after one retry", () => {
    const { top, sub } = setup([L(10, "GoalAdded", { goal: "G1" })]);
    wipe(path.join(sub, "ledger.jsonl"));
    const t0 = Date.now();
    const r = ens(top, ["check"]);
    assert.match(r.out, /error program-unreadable G1/);
    assert.ok(Date.now() - t0 >= 900, "the read was retried after about a second");
  });
  it("a program goal rejects tasks and a ledger outside the roots", () => {
    const { top } = setup([L(10, "GoalAdded", { goal: "G1" })]);
    assert.equal(append(top, "TaskAdded", { task: "G1.T1", goal: "G1" }).code, 2);
    const other = tmp("elsewhere");
    const r = append(top, "GoalAdded", { goal: "G2", kind: "program", ledger: fs.realpathSync(other) });
    assert.equal(r.code, 2);
    assert.match(r.err, /ledger/);
  });
  it("a tap queued for the sub-program lives in the top ledger and holds the sub-task's wait", () => {
    const { top, sub } = setup([L(300, "GoalAdded", { goal: "G1", text: "checkout" })]);
    const topReal = fs.realpathSync(top);
    const subReal = fs.realpathSync(sub);
    cfg(sub, [top]);
    const ok = append(top, "OwnerItemQueued", { item: "I1", kind: "identity", class: "identity", title: "login", place: "phone", minutes: 2, check: "ok", goal: "G1", for: { ledger: subReal, goal: "G1", task: "G1.T1" } }, "backend");
    assert.equal(ok.code, 0, ok.err);
    assert.equal(append(top, "OwnerItemQueued", { item: "I2", kind: "identity", class: "identity", title: "x", place: "p", minutes: 1, goal: "G1", for: { ledger: topReal + "-nope" } }).code, 2, "not inside the program's ledger");
    must(top, "OwnerItemSent", { item: "I1" });
    must(sub, "TaskAdded", { task: "G1.T1", goal: "G1" });
    const w = append(sub, "TaskWaiting", { task: "G1.T1", on: { item: "I1", ledger: topReal } });
    assert.equal(w.code, 0, w.err);
    assert.doesNotMatch(ens(sub, ["check"]).out, /cleared-wait|dead-wait/);
    must(top, "CmdAnswer", { item: "I1", choice: "ok", owner_words: "done" }, "lead");
    const cmd = JSON.parse(fs.readFileSync(path.join(top, "ledger.jsonl"), "utf8").trim().split("\n").filter((l) => l.includes('"CmdAnswer"')).pop() as string);
    must(top, "OwnerItemAnswered", { item: "I1", cmd_ts: cmd.ts, choice: "ok" });
    assert.match(ens(sub, ["check"]).out, /error cleared-wait G1\.T1/);
    assert.equal(append(sub, "TaskWaiting", { task: "G1.T1", on: { item: "I1", ledger: "/outside/nowhere" } }).code, 2);
  });
});
