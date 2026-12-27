// C7 budget with the prioritizer in use: a 100 000-line ledger reduces, checks, ranks and computes alarms in under 2 s of CPU,
// with the alarm paths live: owner_rank contradictions (owner-order), waiting tasks, an open item, a hold and an internal goal.
import { test } from "node:test";
import assert from "node:assert/strict";
import { reduce } from "../../src/reduce.ts";
import { check } from "../../src/check.ts";
import { score } from "../../src/priority.ts";
import { alarmSet, nextDeadline } from "../../src/alarms.ts";

test("100 000 lines: check, rank, alarms and next-deadline stay under 2 s of CPU", { skip: process.env.ENS_PERF_TESTS === "1" ? false : "set ENS_PERF_TESTS=1 to run timing budget tests" }, () => {
  const base = Date.parse("2026-12-01T00:00:00+05:30");
  const ts = (i: number) => new Date(base + i * 20_000 + 5.5 * 3_600_000).toISOString().slice(0, 19) + "+05:30";
  const lines: string[] = [];
  const add = (i: number, ev: string, d: object, by = "backend") => lines.push(JSON.stringify({ ts: ts(i), by, ev, d, v: 1 }));
  let i = 0;
  for (let g = 1; g <= 20; g++) {
    add(i++, "GoalAdded", { goal: `G${g}`, text: `goal ${g}`, owner_rank: g }); // ranks 1..20 against rates 1+(g%9): the order contradicts
    add(i++, "CmdPriority", { goal: `G${g}`, rate: 1 + (g % 9), why: "w" }, "lead");
    add(i++, "PrioritySet", { goal: `G${g}`, rate: 1 + (g % 9), why: "w", cmd_ts: ts(i - 2) });
    add(i++, "MilestoneSet", { goal: `G${g}`, milestone: "M1", outcome: "o", check: "c" });
  }
  add(i++, "GoalAdded", { goal: "G21", text: "tooling", kind: "internal", serves: ["G1", "G2", "G3"] });
  add(i++, "HoldSet", { scope: "G20", end: "2027-01-01T00:00:00+05:30" });
  add(i++, "OwnerItemQueued", { item: "I1", kind: "identity", title: "t", place: "p", minutes: 1, goal: "G5", class: "identity", check: "c", command: "x" });
  let t = 0;
  while (lines.length < 100_000) {
    const g = 1 + (t % 20);
    const id = `G${g}.T${t}`;
    add(i++, "TaskAdded", { task: id, goal: `G${g}` });
    if (t % 3 === 0 && t > 20) { // a third of the tasks wait on the goal's previous task
      add(i++, "TaskWaiting", { task: id, on: { task: `G${g}.T${t - 20}` } });
      t++;
      continue;
    }
    add(i++, "TaskStarted", { task: id, run: "r1", agent: "a" });
    add(i++, "RunEnded", { task: id, run: "r1", status: "done" });
    add(i++, "TaskDone", { task: id, check: "ok" });
    t++;
  }
  const now = ts(i + 600);
  const before = process.cpuUsage();
  const st = reduce(lines);
  const sets = alarmSet(st, now);
  assert.ok(sets.alarms.some((a) => a.code === "owner-order"), "the owner-order path ran");
  check(st, { now, prioritizer: "enforce" });
  score(st, now);
  nextDeadline(st, now);
  const u = process.cpuUsage(before);
  const cpuMs = (u.user + u.system) / 1000;
  assert.ok(cpuMs < 2000, `cpu ${cpuMs} ms`);
});
