import "../tz.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { reduce } from "../../src/reduce.ts";
import { check } from "../../src/check.ts";
import { board } from "../../src/board.ts";

const L = (ts: string, ev: string, d: object, by = "backend") => JSON.stringify({ ts, by, ev, d, v: 1 });
const T = (h: number, m = 0, day = 18) => `2026-12-${day}T${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:00+05:30`;
const render = (lines: string[], now = T(12)) => {
  const s = reduce(lines);
  return board(s, check(s, { now }), now);
};

test("empty board: plain header, one ## heading per section in order, each empty one says none", () => {
  const out = render([]);
  const lines = out.split("\n");
  assert.equal(lines[0], "As of 18-Dec 12:00");
  const heads = lines.filter((l) => /^#/.test(l));
  assert.deepEqual(heads, ["## CHECK", "## GOALS", "## WAITING ON YOU", "## DECIDED FOR YOU", "## RUNNING", "## WAITING", "## HELD", "## LATE", "## TODAY"]);
  assert.match(out, /## CHECK\n\n- clean\n/);
  assert.match(out, /## GOALS\n\n- none\n/);
  assert.match(out, /## TODAY\n\n- none\n$/);
});

test("no setext trap: every line is the header, blank, a ## heading or a list item; no line of only - or =", () => {
  const out = render([
    L(T(1), "GoalAdded", { goal: "G1", text: "alpha # not a heading" }),
    L(T(1), "OwnerItemQueued", { item: "I1", kind: "manual", title: "---", place: "p", minutes: 1 }),
    L(T(1), "OwnerItemQueued", { item: "I2", kind: "manual", title: "===", place: "p", minutes: 1 }),
  ]);
  out.split("\n").forEach((l, i) => {
    if (i === 0 || l === "" || l.startsWith("## ")) return;
    assert.ok(l.startsWith("- "), `not a list item: ${l}`);
    assert.ok(!/^[-=]+$/.test(l), `setext underline: ${l}`);
  });
  assert.ok(!out.split("\n").some((l) => /^# /.test(l)), "no h1");
});

test("markup in free text is escaped and a multi-line title stays on one line", () => {
  const out = render([L(T(1), "OwnerItemQueued", { item: "I1", kind: "manual", title: "a *b* <i>c</i>\nd_e", place: "p", minutes: 1 })]);
  assert.match(out, /- a \\\*b\\\* \\<i\\>c\\<\/i\\> d\\_e \(I1\) · 1 min\n/);
});

test("shows running, waiting, held, owner items, today, each number with a word", () => {
  const out = render([
    L(T(9), "BackendTick", { runs: 1, ready: 0, waiting_owner: 1 }),
    L(T(10), "TaskStarted", { task: "G1.A", run: "r1", agent: "w" }),
    L(T(10), "TaskWaiting", { task: "G1.B", on: { item: "I1" } }),
    L(T(10), "HoldSet", { scope: "G2", end: "friday" }),
    L(T(10), "OwnerItemQueued", { item: "I1", kind: "decision", title: "Pick one", place: "desk", minutes: 5 }),
    L(T(11), "TaskDone", { task: "G1.C", check: "ok" }),
    L(T(11), "TaskDone", { task: "G1.D", check: "ok" }),
  ], T(11, 30));
  assert.match(out, /## RUNNING\n\n- G1\.A\/r1 · running 90 min\n/);
  assert.match(out, /## WAITING\n\n- G1\.B · waiting on item:I1\n/);
  assert.match(out, /## HELD\n\n- G2 · held until friday\n/);
  assert.match(out, /## WAITING ON YOU\n\n- Pick one \(I1\) · 5 min\n/);
  assert.match(out, /## TODAY\n\n- task G1\.C done\n- task G1\.D done\n/);
});

const goalsOf = (out: string) => out.split("## GOALS\n\n")[1].split("\n\n")[0].split("\n");

test("GOALS: a CmdGoal nobody accepted is listed at once, after the open goals; none only when there is neither", () => {
  const cmd = L(T(11, 58), "CmdGoal", { text: "Survey the sample tools: compare three" }, "lead");
  assert.deepEqual(goalsOf(render([cmd])), ["- **Survey the sample tools** · asked, not accepted · 2 min ago · for backend to accept"]);
  assert.match(render([cmd]), /## CHECK\n\n- clean\n/);
  const both = goalsOf(render([L(T(1), "GoalAdded", { goal: "G1", text: "alpha" }), cmd, L(T(11, 59), "CmdGoal", { text: "Second ask" }, "lead")]));
  assert.equal(both.length, 3);
  assert.match(both[0], /^- \*\*alpha\*\* \(G1\) · score/);
  assert.match(both[1], /^- \*\*Survey the sample tools\*\* · asked, not accepted · 2 min ago/);
  assert.match(both[2], /^- \*\*Second ask\*\* · asked, not accepted · 1 min ago/);
});

test("GOALS: an accepted, settled, refused or expired CmdGoal is not listed as asked", () => {
  const cmd = (d: object = {}) => L(T(11), "CmdGoal", { text: "asked thing", ...d }, "lead");
  const accepted = goalsOf(render([cmd(), L(T(11, 1), "GoalAdded", { goal: "G1", cmd_ts: T(11), text: "accepted thing" })]));
  assert.equal(accepted.length, 1);
  assert.match(accepted[0], /^- \*\*accepted thing\*\* \(G1\) · score/);
  assert.deepEqual(goalsOf(render([cmd(), L(T(11, 1), "CmdDone", { cmd_ts: T(11) })])), ["- none"]);
  assert.deepEqual(goalsOf(render([cmd(), L(T(11, 1), "CmdRefused", { cmd_ts: T(11), why: "no" })])), ["- none"]);
  assert.deepEqual(goalsOf(render([cmd({ expires: T(11, 30) })])), ["- none"]);
});

test("RUNNING: with a host limit the heading counts the agent runs against it; without one it is unchanged", () => {
  const s = reduce([
    L(T(11), "TaskStarted", { task: "G1.A", run: "r1", agent: "w" }),
    L(T(11), "TaskStarted", { task: "G1.B", run: "r1", agent: "me", runner: "owner" }),
    L(T(11), "TaskStarted", { task: "G1.SEAT", run: "r1", agent: "s", runner: "seat" }),
  ]);
  const at = (opts?: { maxWorkers?: number | null }) => board(s, [], T(12), false, undefined, undefined, opts);
  assert.match(at({ maxWorkers: 6 }), /\n## RUNNING 1 of 6\n\n- G1\.A\/r1 · running 60 min\n/);
  assert.match(at(), /\n## RUNNING\n\n/);
  assert.match(at({ maxWorkers: null }), /\n## RUNNING\n\n/);
  assert.match(board(reduce([]), [], T(12), false, undefined, undefined, { maxWorkers: 2 }), /\n## RUNNING 0 of 2\n\n- none\n/);
});

test("check errors show a count and at most three lines", () => {
  const out = render(["a", "b", "c", "d", "e"]);
  assert.match(out, /## CHECK\n\n- 5 errors\n- bad-line line:1\n- bad-line line:2\n- bad-line line:3\n\n## GOALS/);
});

test("late lists overdue things", () => {
  const out = render([
    L(T(9), "TaskStarted", { task: "G1.A", run: "r1", agent: "w", budget_min: 10 }),
    L(T(9), "BackendTick", { runs: 1, ready: 0, waiting_owner: 0 }),
  ], T(9, 35));
  assert.match(out, /## LATE\n\n- open-run · G1\.A\/r1/);
});

test("a long title is cut with an ellipsis on one list line", () => {
  const out = render([L(T(9), "OwnerItemQueued", { item: "I1", kind: "manual", title: "x".repeat(300), place: "p", minutes: 1 })]);
  const row = out.split("\n").find((l) => l.includes("xxx"))!;
  assert.ok([...row].length < 170, row);
  assert.match(row, /x…/);
});

test("GOALS: open goals best first, by name with the id after it, score, hours since milestone, owner", () => {
  const out = render([
    L(T(1), "GoalAdded", { goal: "G1", text: "alpha" }),
    L(T(1), "GoalAdded", { goal: "G2", text: "beta" }),
    L(T(1), "GoalAdded", { goal: "G3", text: "gamma" }),
    L(T(1), "GoalAdded", { goal: "G4", text: "closed" }),
    L(T(2), "GoalDone", { goal: "G4" }),
    L(T(3), "PrioritySet", { goal: "G1", rate: 6, why: "w", cmd_ts: T(3) }),
    L(T(4), "PrioritySet", { goal: "G1", rate: 8, why: "w", cmd_ts: T(4) }),
    L(T(6), "MilestoneSet", { goal: "G1", milestone: "M1", outcome: "o", check: "c" }),
    L(T(7), "MilestoneReached", { goal: "G1", milestone: "M1", evidence: "e" }),
    L(T(8), "Note", { kind: "milestone-reached", goal: "G2" }),
    L(T(9), "GoalOwnerSet", { goal: "G2", agent: "backend:G2", why: "w", cmd_ts: T(9) }),
  ], T(12));
  const lines = out.split("\n");
  const rows = lines.slice(lines.indexOf("## GOALS") + 2).filter((l) => l.startsWith("- ")).slice(0, 3);
  assert.deepEqual(rows, [
    "- **alpha** (G1) · score 11.3 · 5 h since last milestone · owner backend",
    "- **beta** (G2) · score 1.9 · 4 h since last milestone · owner backend:G2",
    "- **gamma** (G3) · score 1.9 · 11 h since added · owner backend",
  ]);
  assert.ok(!out.includes("**closed**"), "a closed goal is not under GOALS");
  assert.match(out, /## TODAY\n\n- goal closed \(G4\) done\n/);
});

test("GOALS: the name is the title before the first colon, else the whole text", () => {
  const out = render([
    L(T(1), "GoalAdded", { goal: "G1", text: "Ens core: replace the running parts with code" }),
    L(T(1), "GoalAdded", { goal: "G2", text: "No colon here at all" }),
  ]);
  assert.match(out, /- \*\*Ens core\*\* \(G1\) · score/);
  assert.match(out, /- \*\*No colon here at all\*\* \(G2\) · score/);
});

test("GOALS: a GoalAdded with no text takes the words of the CmdGoal it settles, even when two share a ts; no CmdGoal shows the id", () => {
  const out = render([
    L(T(1), "CmdGoal", { text: "Fix memory: make limits permanent" }, "lead"),
    L(T(1), "CmdGoal", { text: "Close the incident" }, "lead"),
    L(T(2), "GoalAdded", { goal: "G1", cmd_ts: T(1), rank: 1 }),
    L(T(2), "GoalAdded", { goal: "G2", cmd_ts: T(1), rank: 1 }),
    L(T(2), "GoalAdded", { goal: "G3", rank: 1 }),
    L(T(2), "GoalAdded", { goal: "G4", cmd_ts: T(1), rank: 1, text: "Own text: wins" }),
  ]);
  assert.match(out, /- \*\*Fix memory\*\* \(G1\) · score/);
  assert.match(out, /- \*\*Close the incident\*\* \(G2\) · score/);
  assert.match(out, /- \*\*G3\*\* · score/);
  assert.match(out, /- \*\*Own text\*\* \(G4\) · score/);
});
