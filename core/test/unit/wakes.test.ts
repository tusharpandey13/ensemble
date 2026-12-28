import "../tz.ts";
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { reduce } from "../../src/reduce.ts";
import { wakes } from "../../src/wakes.ts";
import type { Agents } from "../../src/wakes.ts";
import type { Facts } from "../../src/check.ts";

const L = (ts: string, ev: string, d: object, by = "backend") => JSON.stringify({ ts, by, ev, d, v: 1 });
const T = (h: number, m = 0) => `2026-12-18T${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:00+05:30`;
const UUID_A = "11111111-1111-4111-8111-111111111111";
const UUID_B = "22222222-2222-4222-8222-222222222222";

function run(lines: string[], facts: Partial<Facts> = {}, agents: Agents | null = null) {
  return wakes(lines, reduce(lines), { now: T(12), ...facts }, agents);
}
const kinds = (lines: string[], facts: Partial<Facts> = {}, agents: Agents | null = null) =>
  run(lines, facts, agents).wakes.map((w) => `${w.kind}:${w.subject}`);

const goal = L(T(9), "GoalAdded", { goal: "G1" });
const task = L(T(9, 1), "TaskAdded", { task: "G1.A", goal: "G1" });
const wait = (on: unknown, at = T(10)) => L(at, "TaskWaiting", { task: "G1.A", on });

describe("reason kinds", () => {
  test("cleared-wait for each typed wait, with since set per wait type", () => {
    const one = (on: unknown, extra: string[], facts: Partial<Facts> = {}) => run([goal, task, wait(on), ...extra], facts).wakes;
    const done = L(T(10, 5), "TaskDone", { task: "G1.B", check: "x" });
    let w = one({ task: "G1.B" }, [done]);
    assert.equal(w.length, 1);
    assert.equal(w[0].kind, "cleared-wait");
    assert.equal(w[0].subject, "G1.A");
    assert.equal(w[0].since, T(10, 5));
    assert.equal(w[0].severity, "error");
    assert.match(w[0].key, /^cleared-wait:G1\.A:[0-9a-f]{12}$/);
    w = one({ item: "I1" }, [L(T(11), "OwnerItemWithdrawn", { item: "I1" })]);
    assert.equal(w[0].since, T(11));
    w = one({ run: "G1.B/r1" }, [L(T(11, 1), "RunStopped", { task: "G1.B", run: "r1" })]);
    assert.equal(w[0].since, T(11, 1));
    w = one({ sitting_step: "S1" }, [L(T(11, 2), "SittingStepDone", { sitting_step: "S1" })]);
    assert.equal(w[0].since, T(11, 2));
    w = one({ at: T(11) }, []);
    assert.equal(w[0].since, T(11));
    w = one({ note: { kind: "k", n: 1 } }, [L(T(11, 3), "Note", { kind: "k", n: 1, more: 2 })]);
    assert.equal(w[0].since, T(11, 3));
    // the module, not the core, knows when a pin or file wait first held
    const sha = "a".repeat(64), sha2 = "b".repeat(64);
    w = one({ pin: "StepOne", was: sha }, [], { pins: { StepOne: [sha2] } });
    assert.equal(w.length, 1);
    assert.equal(w[0].since, null);
    w = one({ file: "out.txt" }, [], { files: { "out.txt": Date.parse(T(10)) + 5000 } });
    assert.equal(w[0].since, null);
    // an array wait takes the latest leaf
    w = one([{ task: "G1.B" }, { at: T(11) }], [done]);
    assert.equal(w[0].since, T(11));
    assert.deepEqual(one({ task: "G1.B" }, []), []);
    assert.deepEqual(one({ at: T(13) }, []), []);
  });

  test("cross-ledger item wait: since is the closing time in the other ledger", () => {
    const remote = reduce([L(T(10, 30), "OwnerItemQueued", { item: "I9", kind: "decision", title: "t", place: "p", minutes: 1 }), L(T(11, 30), "OwnerItemAnswered", { item: "I9", choice: "x" })]);
    const w = run([goal, task, wait({ item: "I9", ledger: "/other" })], { remote: { "/other": remote } }).wakes;
    assert.equal(w.length, 1);
    assert.equal(w[0].since, T(11, 30));
  });

  test("a later line that acts on the wait closes the reason", () => {
    const base = [goal, task, wait({ at: T(11) })];
    assert.equal(kinds(base).length, 1);
    for (const ev of ["TaskReady", "TaskStarted", "TaskCancelled", "TaskDone", "TaskFailed"]) {
      assert.deepEqual(kinds([...base, L(T(11, 5), ev, ev === "TaskStarted" ? { task: "G1.A", run: "r1", agent: UUID_A } : { task: "G1.A" })]).filter((k) => k.startsWith("cleared-wait")), [], ev);
    }
    // a new wait on the same task has a new opening line, so a new key
    const k1 = run(base).wakes[0].key;
    const k2 = run([...base, wait({ at: T(11, 30) }, T(11, 10))]).wakes[0].key;
    assert.notEqual(k1, k2);
  });

  test("an untyped wait and a bad line open nothing", () => {
    const legacy = JSON.stringify({ ts: T(10), by: "backend", ev: "TaskWaiting", d: { task: "G1.A", on: "free text" } });
    assert.deepEqual(kinds([goal, task, legacy, "not json", "{}"]), []);
  });

  test("cmd: routed by goal, then scope, then task; none is unrouted; CmdDone closes it", () => {
    const cmd = (ev: string, d: object, m = 1) => L(T(11, m), ev, d, "lead");
    const lines = [goal, task,
      cmd("CmdFeedback", { goal: "G1", text: "x" }, 1),
      cmd("CmdHold", { scope: "task:G1.A" }, 2),
      cmd("CmdHold", { scope: "goal:G1" }, 3),
      cmd("CmdAnswer", { task: "G1.A", text: "x" }, 4),
      cmd("CmdFeedback", { text: "no goal" }, 5)];
    const w = run(lines).wakes.filter((x) => x.kind === "cmd");
    assert.equal(w.length, 5);
    assert.deepEqual(w.map((x) => x.to), ["backend:G1", "backend:G1", "backend:G1", "backend:G1", "unrouted"]);
    assert.equal(w.find((x) => x.to === "unrouted")!.parked, null);
    const done = L(T(11, 9), "CmdDone", { cmd_ts: T(11, 1) });
    assert.equal(run([...lines, done]).wakes.filter((x) => x.kind === "cmd").length, 4);
    const owned = [L(T(9, 2), "GoalOwnerSet", { goal: "G1", agent: "backend:G1", why: "w" }, "lead"), ...lines];
    assert.deepEqual(run(owned).wakes.filter((x) => x.kind === "cmd").map((x) => x.to), ["backend:G1", "backend:G1", "backend:G1", "backend:G1", "unrouted"]);
  });

  test("run-finished: an open run whose agent the caller reports gone; job-runner waiters report running", () => {
    const lines = [goal, task, L(T(10), "TaskStarted", { task: "G1.A", run: "r1", agent: UUID_A })];
    assert.deepEqual(kinds(lines), [], "no agent statuses: nothing opens");
    assert.deepEqual(kinds(lines, {}, { [UUID_A]: "running" }), []);
    assert.deepEqual(kinds(lines, {}, { [UUID_B]: "idle" }), [], "another agent");
    for (const st of ["idle", "error", "closed", "archived"] as const) assert.deepEqual(kinds(lines, {}, { [UUID_A]: st }), ["run-finished:G1.A/r1"], st);
    const w = run(lines, {}, { [UUID_A]: "idle" }).wakes[0];
    assert.equal(w.since, T(12));
    assert.equal(w.agent, UUID_A);
    assert.equal(w.fallback, true);
    assert.equal(w.to, "backend:G1");
    assert.deepEqual(kinds([...lines, L(T(11), "RunEnded", { task: "G1.A", run: "r1", status: "done" })], {}, { [UUID_A]: "idle" }), []);
  });

  test("deadline: an expired hold with no HoldEnded; `all` goes to the backend and the leader", () => {
    const hold = (scope: string) => L(T(10), "HoldSet", { scope, end: T(11), why: "w" }, "lead");
    let w = run([goal, task, hold("G1")]).wakes;
    assert.deepEqual(w.map((x) => `${x.kind}:${x.subject}:${x.to}:${x.since}`), [`deadline:G1:backend:G1:${T(11)}`]);
    assert.equal(w[0].severity, "warn");
    assert.deepEqual(kinds([goal, task, hold("G1"), L(T(11, 5), "HoldEnded", { scope: "G1" }, "lead")]), []);
    assert.deepEqual(kinds([goal, task, L(T(10), "HoldSet", { scope: "G1", end: T(13), why: "w" }, "lead")]), [], "not yet ended");
    w = run([goal, task, hold("all")]).wakes;
    assert.deepEqual(w.map((x) => x.to).sort(), ["backend", "leader"]);
    assert.equal(new Set(w.map((x) => x.key)).size, 2);
    w = run([goal, task, hold("task:G1.A")]).wakes;
    assert.equal(w[0].to, "backend:G1");
  });

  test("alarm: the latest leader wake of an open alarm, keyed by its due time", () => {
    const at = (h: number) => new Date(Date.parse("2026-12-20T00:00:00+05:30") + h * 3_600_000 + 5.5 * 3_600_000).toISOString().slice(0, 19) + "+05:30";
    const A = (h: number, ev: string, d: object, by = "backend") => JSON.stringify({ ts: at(h), by, ev, d, v: 1 });
    const lines = [A(0, "GoalAdded", { goal: "G1" }), A(0.1, "CmdPriority", { goal: "G1", rate: 9, why: "w" }, "lead"), A(0.101, "PrioritySet", { goal: "G1", rate: 9, why: "w", cmd_ts: at(0.1) })];
    const w = wakes(lines, reduce(lines), { now: at(6.1) }, null).wakes.filter((x) => x.kind === "alarm");
    assert.equal(w.length, 1);
    assert.equal(w[0].to, "leader");
    assert.match(w[0].key, /^alarm:no-outcome:G1:2026-12-20T06:\d\d:\d\d\+05:30$/);
    assert.equal(w[0].key, `alarm:no-outcome:G1:${w[0].since}`);
    assert.equal(w[0].severity, "alarm");
    const alarmsAt = (f: object) => wakes(lines, reduce(lines), f as never, null).wakes.filter((x) => x.kind === "alarm").length; // the CmdPriority line is a pending command, a different reason
    assert.equal(alarmsAt({ now: at(5.9) }), 0);
    assert.equal(alarmsAt({ now: at(6.1), prioritizer: "off" }), 0);
  });
});

describe("keys", () => {
  const body = [goal, task, wait({ at: T(11) })];
  test("the same content gives the same key at any position; a moved line keeps its key", () => {
    const k = run(body).wakes[0].key;
    const pad = [L(T(8), "Note", { kind: "x" }), L(T(8, 1), "Note", { kind: "y" })];
    assert.equal(run([...pad, ...body]).wakes[0].key, k, "lines inserted before it");
    assert.equal(run([goal, task, L(T(10, 30), "Note", { kind: "z" }), wait({ at: T(11) })]).wakes[0].key, k, "a line inserted between");
    assert.equal(run([goal, task, wait({ at: T(11) }), L(T(10, 30), "Note", { kind: "z" })]).wakes[0].key, k, "a line after it");
    assert.equal(run(body).wakes[0].key, k, "the same lines again");
  });
  test("a changed opening line is a new key", () => {
    assert.notEqual(run([goal, task, wait({ at: T(11) }, T(10, 1))]).wakes[0].key, run(body).wakes[0].key);
  });
  test("a cmd, a run and a hold are keyed by their opening line", () => {
    const lines = [goal, task, L(T(10), "TaskStarted", { task: "G1.A", run: "r1", agent: UUID_A }), L(T(10, 5), "HoldSet", { scope: "G1", end: T(11) }, "lead"), L(T(11, 1), "CmdFeedback", { goal: "G1", text: "x" }, "lead")];
    const a = run(lines, {}, { [UUID_A]: "idle" }).wakes.map((w) => w.key).sort();
    const b = run([L(T(8), "Note", { kind: "pad" }), ...lines], {}, { [UUID_A]: "idle" }).wakes.map((w) => w.key).sort();
    assert.equal(a.length, 3);
    assert.deepEqual(a, b);
  });
});

describe("parked", () => {
  const waiting = [goal, task, L(T(9, 2), "TaskAdded", { task: "G1.B", goal: "G1" }), wait({ at: T(11) })];
  test("not parked: the owner has no open run and no hold", () => {
    assert.equal(run(waiting).wakes[0].parked, null);
  });
  test("run-limit: the owner already has another run open", () => {
    const w = run([...waiting, L(T(10, 30), "TaskStarted", { task: "G1.B", run: "r1", agent: UUID_A })]).wakes.filter((x) => x.kind === "cleared-wait");
    assert.equal(w[0].parked, "run-limit");
  });
  test("a run on another goal's backend does not park it", () => {
    const g2 = [L(T(9), "GoalAdded", { goal: "G2" }), L(T(9, 1), "TaskAdded", { task: "G2.A", goal: "G2" }),
      L(T(9, 2), "GoalOwnerSet", { goal: "G1", agent: "backend:G1", why: "w" }, "lead"), L(T(9, 3), "GoalOwnerSet", { goal: "G2", agent: "backend:G2", why: "w" }, "lead")];
    const w = run([...g2, ...waiting, L(T(10, 30), "TaskStarted", { task: "G2.A", run: "r1", agent: UUID_A })]).wakes.filter((x) => x.kind === "cleared-wait");
    assert.equal(w[0].parked, null);
  });
  test("hold: a hold covers the goal or the task", () => {
    for (const scope of ["G1", "goal:G1", "task:G1.A"]) {
      const w = run([...waiting, L(T(10, 40), "HoldSet", { scope, end: T(14), why: "w" }, "lead")]).wakes.filter((x) => x.kind === "cleared-wait");
      assert.equal(w[0].parked, "hold", scope);
    }
    const ended = run([...waiting, L(T(10, 40), "HoldSet", { scope: "G1", end: T(11, 30), why: "w" }, "lead")]).wakes.filter((x) => x.kind === "cleared-wait");
    assert.equal(ended[0].parked, null, "an expired hold parks nothing");
  });
});

describe("who is woken", () => {
  const cleared = [goal, task, wait({ at: T(11) })];
  const started = (ts: string, task: string, agent: string, run = "r1") => L(ts, "TaskStarted", { task, run, agent });
  const end = (ts: string, task: string, run = "r1") => L(ts, "RunEnded", { task, run, status: "done" });
  const first = (lines: string[]) => run(lines).wakes.find((x) => x.kind === "cleared-wait")!;

  test("1. the goal's latest GoalOwnerSet role", () => {
    const w = first([L(T(9, 2), "GoalOwnerSet", { goal: "G1", agent: "backend:G1", why: "a" }, "lead"), L(T(9, 3), "GoalOwnerSet", { goal: "G1", agent: "leader:sub", why: "b" }, "lead"), ...cleared]);
    assert.deepEqual([w.to, w.agent, w.fallback], ["leader:sub", null, false]);
  });
  test("an owner beats the agent of a run", () => {
    const w = first([L(T(9, 2), "GoalOwnerSet", { goal: "G1", agent: "backend:G1", why: "a" }, "lead"), started(T(9, 5), "G1.Z", UUID_A), end(T(9, 6), "G1.Z"), ...cleared]);
    assert.deepEqual([w.to, w.agent, w.fallback], ["backend:G1", null, false]);
  });
  test("2. else the agent of the goal's latest TaskStarted, marked fallback", () => {
    const w = first([started(T(9, 5), "G1.Z", UUID_A), end(T(9, 6), "G1.Z"), started(T(9, 7), "G1.Y", UUID_B), end(T(9, 8), "G1.Y"), ...cleared]);
    assert.deepEqual([w.to, w.agent, w.fallback], ["backend:G1", UUID_B, true]);
  });
  test("a run of another goal does not name the agent", () => {
    const w = first([started(T(9, 5), "G2.Z", UUID_A), end(T(9, 6), "G2.Z"), ...cleared]);
    assert.deepEqual([w.to, w.agent, w.fallback], ["backend:G1", null, false]);
  });
  test("3. else the role of the goal with no agent; a reason with no goal is the remainder backend", () => {
    const w = first(cleared);
    assert.deepEqual([w.to, w.agent, w.fallback], ["backend:G1", null, false]);
    const nogoal = run([L(T(10), "HoldSet", { scope: "all", end: T(11) }, "lead")]).wakes.map((x) => x.to).sort();
    assert.deepEqual(nogoal, ["backend", "leader"]);
  });
});

describe("robust", () => {
  test("a time-backwards line and a legacy bad line do not break it", () => {
    const lines = [goal, task, L(T(10, 30), "Note", { kind: "a" }), L(T(9), "Note", { kind: "b" }), "garbage", wait({ at: T(11) })];
    assert.deepEqual(kinds(lines), ["cleared-wait:G1.A"]);
  });
  test("next_deadline is the earliest future at wait or hold end", () => {
    const lines = [goal, task, wait({ at: T(14) }), L(T(10), "HoldSet", { scope: "G1", end: T(13), why: "w" }, "lead")];
    assert.equal(run(lines).next_deadline, T(13));
    assert.equal(run([goal, task]).next_deadline, null);
  });
  test("the order is alarm, error, warn, then the oldest first", () => {
    const lines = [goal, task, L(T(9, 2), "TaskAdded", { task: "G1.B", goal: "G1" }),
      wait({ at: T(11) }, T(10)), L(T(10, 1), "TaskWaiting", { task: "G1.B", on: { at: T(10, 30) } }), L(T(10, 2), "HoldSet", { scope: "G1", end: T(10, 3) }, "lead")];
    const ks = run(lines).wakes.map((w) => `${w.kind}:${w.subject}`);
    assert.deepEqual(ks, ["cleared-wait:G1.B", "cleared-wait:G1.A", "deadline:G1"]);
  });
});

describe("P9 seat runs", () => {
  const SEAT_UUID = "55555555-5555-4555-8555-555555555555";
  const owner = L(T(9, 2), "GoalOwnerSet", { goal: "G1", agent: "backend:G1", why: "w" }, "lead");
  const seat = (run = "r1", at = T(10)) => L(at, "TaskStarted", { task: "G1.SEAT", run, runner: "seat", agent: SEAT_UUID, brief: "b.md" });
  const base = [goal, owner, task, L(T(9, 3), "TaskAdded", { task: "G1.SEAT", goal: "G1" }), seat()];
  const seatWakes = (agents: Agents | null, lines = base) => run(lines, {}, agents).wakes.filter((w) => w.kind === "seat-lost");

  test("archived or error opens seat-lost to the leader; the key is stable", () => {
    for (const st of ["archived", "error"] as const) {
      const w = seatWakes({ [SEAT_UUID]: st });
      assert.equal(w.length, 1, st);
      assert.equal(w[0].to, "leader");
      assert.equal(w[0].severity, "error");
      assert.equal(w[0].subject, "G1.SEAT/r1");
      assert.match(w[0].key, /^seat-lost:G1\.SEAT\/r1:[0-9a-f]{12}$/);
      assert.equal(w[0].reason, `seat G1.SEAT/r1 (role backend:G1): agent ${SEAT_UUID} is ${st}; start a new agent with the same ens.role and ens.state labels. It writes RunLost for r1, then TaskStarted r2`);
    }
    const k = seatWakes({ [SEAT_UUID]: "archived" })[0].key;
    assert.equal(seatWakes({ [SEAT_UUID]: "error" })[0].key, k);
    const pad = [L(T(8), "Note", { kind: "pad" }), ...base];
    assert.equal(seatWakes({ [SEAT_UUID]: "archived" }, pad)[0].key, k, "lines inserted before it");
  });

  test("idle, closed, running and no agent input open nothing", () => {
    for (const st of ["idle", "closed", "running"] as const) assert.deepEqual(seatWakes({ [SEAT_UUID]: st }), [], st);
    assert.deepEqual(seatWakes(null), []);
    assert.deepEqual(seatWakes({}), []);
  });

  test("there is no run-finished for a seat, and RunLost closes seat-lost", () => {
    assert.deepEqual(kinds(base, {}, { [SEAT_UUID]: "archived" }), ["seat-lost:G1.SEAT/r1"]);
    const lost = [...base, L(T(11), "RunLost", { task: "G1.SEAT", run: "r1" })];
    assert.deepEqual(kinds(lost, {}, { [SEAT_UUID]: "archived" }), []);
  });

  test("a cleared wait of the seat's role is not parked run-limit by its seat", () => {
    const lines = [...base, L(T(9, 4), "TaskAdded", { task: "G1.B", goal: "G1" }), L(T(10, 1), "TaskWaiting", { task: "G1.B", on: { at: T(11) } })];
    const w = run(lines).wakes.filter((x) => x.kind === "cleared-wait");
    assert.equal(w.length, 1);
    assert.equal(w[0].parked, null);
    // the same run as an agent run does park it
    const asAgent = lines.map((l) => l.includes('"runner":"seat"') ? L(T(10), "TaskStarted", { task: "G1.SEAT", run: "r1", agent: SEAT_UUID }) : l);
    assert.equal(run(asAgent).wakes.filter((x) => x.kind === "cleared-wait")[0].parked, "run-limit");
  });

  test("a role with an open seat run gets the seat's agent and fallback false", () => {
    const lines = [...base, L(T(9, 4), "TaskAdded", { task: "G1.B", goal: "G1" }), L(T(10, 1), "TaskWaiting", { task: "G1.B", on: { at: T(11) } })];
    const w = run(lines).wakes.find((x) => x.kind === "cleared-wait")!;
    assert.equal(w.to, "backend:G1");
    assert.equal(w.agent, SEAT_UUID);
    assert.equal(w.fallback, false);
    // an ended seat run no longer resolves; there is no agent run, so no agent at all
    const ended = [...lines, L(T(10, 5), "RunEnded", { task: "G1.SEAT", run: "r1", status: "done" })];
    const e = run(ended).wakes.find((x) => x.kind === "cleared-wait")!;
    assert.equal(e.agent, null);
  });

  test("with no GoalOwnerSet the role is backend:<goal>; a cmd and a deadline resolve to the seat too", () => {
    const noOwner = base.filter((l) => l !== owner);
    const lines = [...noOwner, L(T(10, 2), "CmdFeedback", { goal: "G1", text: "x" }, "lead")];
    const c = run(lines).wakes.find((x) => x.kind === "cmd")!;
    assert.equal(c.to, "backend:G1");
    assert.equal(c.agent, SEAT_UUID);
    assert.equal(c.fallback, false);
  });

  test("a seat never becomes the fallback agent of an agent run's goal", () => {
    const lines = [goal, task, L(T(9, 3), "TaskAdded", { task: "G1.SEAT", goal: "G1" }), seat(), L(T(10, 1), "TaskWaiting", { task: "G1.A", on: { at: T(11) } })];
    const w = run(lines).wakes.find((x) => x.kind === "cleared-wait")!;
    assert.equal(w.agent, SEAT_UUID); // by role resolution, not fallback
    assert.equal(w.fallback, false);
  });
});
