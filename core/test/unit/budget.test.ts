import "../tz.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { reduce } from "../../src/reduce.ts";
import { check } from "../../src/check.ts";
import { reworkLoops, startOverBudget, taskFamily } from "../../src/budget.ts";

let n = 0;
const L = (ev: string, d: object, by = "backend") => JSON.stringify({ ts: `2026-12-18T10:${String(n++ % 60).padStart(2, "0")}:00+05:30`, by, ev, d, v: 1 });
const start = (task: string, run: string, extra: object = {}) => L("TaskStarted", { task, run, agent: "w", ...extra });
const NOW = "2026-12-18T12:00:00+05:30";
const loops = (lines: string[]) => reworkLoops(reduce(lines));

test("family stem: trailing lowercase letters after the last digit are dropped", () => {
  assert.equal(taskFamily("G2.T3b"), "G2.T3");
  assert.equal(taskFamily("G7.P3bcrit"), "G7.P3");
  assert.equal(taskFamily("G15.F44CMPcrit"), "G15.F44CMP");
  assert.equal(taskFamily("G2.T3"), "G2.T3");
  assert.equal(taskFamily("G2.T10"), "G2.T10");
  assert.equal(taskFamily("G2.T3b2"), "G2.T3b2"); // ends in a digit: nothing to strip
  assert.equal(taskFamily("G2.T3B"), "G2.T3B"); // uppercase is part of the stem
});

test("runs are distinct (task, run) pairs across the family; seat runs are not counted", () => {
  const lines = [start("G1.T1", "r1"), start("G1.T1b", "r1"), start("G1.T1", "r2"), start("G1.T1", "r2"), start("G1.SEAT", "s1", { runner: "seat" })];
  assert.deepEqual(loops(lines), []); // 3 distinct runs: the repeated r2 line is one run
  assert.deepEqual(loops([...lines, start("G1.T1c", "r1")]), [["G1.T1", 4]]);
});

test("a family with fewer than 4 runs never warns; the 4th run does", () => {
  const three = [start("G1.T1", "r1"), start("G1.T1", "r2"), start("G1.T1", "r3")];
  assert.deepEqual(loops(three), []);
  assert.deepEqual(loops([...three, start("G1.T1", "r4")]), [["G1.T1", 4]]);
  // another family is counted on its own
  assert.deepEqual(loops([...three, start("G1.T2", "r1")]), []);
});

test("a JudgeChose on any task of the family lifts it for 3 more starts, then the family needs another", () => {
  const base = [start("G1.T1", "r1"), start("G1.T1", "r2"), start("G1.T1", "r3")];
  const judge = L("JudgeChose", { task: "G1.T1b", choice: "retry" });
  const after = (k: number) => Array.from({ length: k }, (_, i) => start("G1.T1", `x${i}`));
  assert.deepEqual(loops([...base, judge, ...after(3)]), []); // runs 4, 5, 6
  assert.deepEqual(loops([...base, judge, ...after(4)]), [["G1.T1", 7]]); // run 7 is uncovered
  assert.deepEqual(loops([...base, judge, ...after(4), L("JudgeChose", { task: "G1.T1", choice: "retry" })]), []); // a judge after the loop clears it at once
  // a judge on another family lifts nothing here
  assert.deepEqual(loops([...base, L("JudgeChose", { task: "G1.T2", choice: "retry" }), ...after(1)]), [["G1.T1", 4]]);
});

test("a budget-lift Note counts like a judge; other Note kinds and a lift for another family do not", () => {
  const base = [start("G1.T1", "r1"), start("G1.T1", "r2"), start("G1.T1", "r3")];
  const lift = L("Note", { kind: "budget-lift", task: "G1.T1", why: "new brief" });
  assert.deepEqual(loops([...base, lift, start("G1.T1", "r4")]), []);
  assert.deepEqual(loops([...base, L("Note", { kind: "decision", task: "G1.T1", why: "x" }), start("G1.T1", "r4")]), [["G1.T1", 4]]);
  assert.deepEqual(loops([...base, L("Note", { kind: "budget-lift", task: "G9.T1", why: "x" }), start("G1.T1", "r4")]), [["G1.T1", 4]]);
  // a lift written after the 4th start covers the 3 starts that follow it
  assert.deepEqual(loops([...base, start("G1.T1", "r4"), lift, start("G1.T1", "r5"), start("G1.T1", "r6"), start("G1.T1", "r7")]), []);
  assert.deepEqual(loops([...base, start("G1.T1", "r4"), lift, start("G1.T1", "r5"), start("G1.T1", "r6"), start("G1.T1", "r7"), start("G1.T1", "r8")]), [["G1.T1", 8]]);
});

test("ens check: rework-loop warns once per family with the count, and judge-due is gone", () => {
  const lines = [start("G1.T1", "r1"), start("G1.T1b", "r1"), start("G1.T1", "r2"), start("G1.T1c", "r1")];
  const a = check(reduce(lines), { now: NOW }).filter((x) => x.code === "rework-loop" || x.code === "judge-due");
  assert.deepEqual(a.map((x) => `${x.severity} ${x.code} ${x.subject} ${x.detail}`), ["warn rework-loop G1.T1 4 runs, no judge or budget lift"]);
  const lifted = check(reduce([...lines, L("JudgeChose", { task: "G1.T1", choice: "go" })]), { now: NOW });
  assert.deepEqual(lifted.filter((x) => x.code === "rework-loop"), []);
});

test("startOverBudget: the 4th new run is over, a known run is not new, the 4th after a lift is covered", () => {
  const base = [start("G1.T1", "r1"), start("G1.T1", "r2"), start("G1.T1", "r3")];
  assert.equal(startOverBudget(reduce(base.slice(0, 2)), "G1.T1", "r3"), null);
  assert.deepEqual(startOverBudget(reduce(base), "G1.T1b", "r1"), { family: "G1.T1", runs: 4 });
  assert.equal(startOverBudget(reduce(base), "G1.T1", "r3"), null); // r3 is already a run
  assert.equal(startOverBudget(reduce([...base, L("Note", { kind: "budget-lift", task: "G1.T1", why: "x" })]), "G1.T1", "r4"), null);
  const lifted = [...base, L("JudgeChose", { task: "G1.T1", choice: "go" }), start("G1.T1", "r4"), start("G1.T1", "r5"), start("G1.T1", "r6")];
  assert.deepEqual(startOverBudget(reduce(lifted), "G1.T1", "r7"), { family: "G1.T1", runs: 7 });
});
