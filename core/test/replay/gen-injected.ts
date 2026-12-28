// Writes the 24 injected cases of the Wakes section of core/SPEC.md to ./injected/NN-name/{case.json,ledger.jsonl[,ledger2.jsonl]}.
//   node gen-injected.ts [outDir]
// The output is data: a language-neutral fixture set (a ledger, the steps to expose, the agent statuses, the expected reasons).
// Run injected.ts to check them against `ens wakes`. Deterministic: fixed times, no clock reads.
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { isoIst } from "./lib.ts";

const T0 = Date.parse("2026-12-19T10:00:00+05:30");
const at = (min: number) => isoIst(T0 + min * 60_000);
const AG = "11111111-1111-4111-8111-111111111111";
const AG2 = "22222222-2222-4222-8222-222222222222";
const SHA_A = "a".repeat(64);
const SHA_B = "b".repeat(64);
type Ln = { ts: string; by: string; ev: string; d: any; v: number };
const mk = (min: number, by: string, ev: string, d: any): Ln => ({ ts: at(min), by, ev, d, v: 1 });
const goal = (min: number, g: string) => mk(min, "backend", "GoalAdded", { goal: g, text: `goal ${g}` });
const task = (min: number, t: string) => mk(min, "backend", "TaskAdded", { task: t, goal: t.split(".")[0], title: `task ${t}` });
const wait = (min: number, t: string, on: any) => mk(min, "backend", "TaskWaiting", { task: t, on });
const done = (min: number, t: string) => mk(min, "backend", "TaskDone", { task: t, check: "ok" });
const ready = (min: number, t: string) => mk(min, "backend", "TaskReady", { task: t });
const start = (min: number, t: string, run: string, agent: string) => mk(min, "backend", "TaskStarted", { task: t, run, agent });
const note = (min: number, by = "backend") => mk(min, by, "Note", { kind: "filler" });

type Want = { kind?: string; to?: string; subject?: string; since?: string | null; parked?: string | null; agent?: string | null };
type Step = {
  label: string; now: number; lines?: number; lines2?: number; files?: { [f: string]: string }; agents?: { [id: string]: string };
  config?: any; anchor?: boolean; tamper?: string; rewrite?: boolean;
  expect?: { mode?: string; wakes?: Want[]; n_wakes?: number; same_keys_as?: string; next_deadline?: string };
};
type Case = {
  id: number; name: string; title: string; level: "core" | "core+module";
  config?: any; config_exact?: boolean; steps: Step[];
  module?: { steps?: string[]; ops?: { [label: string]: "lose-state" | "restart" }; expect: { total?: number; kinds?: { [k: string]: number }; messages?: { kind?: string; to?: string; keys?: number; carried?: number }[] } };
  module_only: string[];
};
const out: { c: Case; ledger: Ln[]; ledger2?: Ln[] }[] = [];
const add = (c: Case, ledger: Ln[], ledger2?: Ln[]) => out.push({ c, ledger, ledger2 });
const gate = (g: string, n: number, min0: number): Ln[] => {
  // n waiters on n gate tasks, then the gates done one by one: returns setup lines (no completions)
  const l: Ln[] = [];
  for (let i = 1; i <= n; i++) { l.push(task(min0, `${g}.W${i}`)); l.push(task(min0, `${g}.D${i}`)); l.push(wait(min0, `${g}.W${i}`, { task: `${g}.D${i}` })); }
  return l;
};

// 1. A pin row changes while the waiting backend is idle.
add({ id: 1, name: "pin-row-changes", title: "A pin row changes in PINS.md while the waiting backend is idle: cleared-wait in one tick, since null (the module fills first_seen)", level: "core",
  config: { pins: "{{DIR}}/PINS.md" }, module_only: ["since is the first tick that saw the wait hold: the module fills first_seen from its state"],
  steps: [
    { label: "s0", now: 5, files: { "PINS.md": `| STEP1 | x | ${SHA_A} |\n` }, expect: { wakes: [] } },
    { label: "s1", now: 6, files: { "PINS.md": `| STEP1 | x | ${SHA_B} |\n` }, expect: { wakes: [{ kind: "cleared-wait", to: "backend:G1", subject: "G1.A", since: null }] } },
  ] }, [goal(0, "G1"), task(1, "G1.A"), wait(2, "G1.A", { pin: "STEP1", was: SHA_A })]);

// 2. SittingStepDone clears a sitting_step wait.
add({ id: 2, name: "sitting-step-done", title: "SittingStepDone clears a sitting_step wait", level: "core", module_only: [],
  steps: [
    { label: "before", now: 8, lines: 3, expect: { wakes: [] } },
    { label: "after", now: 11, expect: { wakes: [{ kind: "cleared-wait", to: "backend:G1", subject: "G1.A", since: at(10) }] } },
  ] }, [goal(0, "G1"), task(1, "G1.A"), wait(2, "G1.A", { sitting_step: "SS1" }), mk(10, "lead", "SittingStepDone", { sitting_step: "SS1" })]);

// 3. Cross-ledger item answered in the parent ledger clears a sub-ledger task's wait.
add({ id: 3, name: "cross-ledger-item", title: "A cross-ledger item answered in the parent ledger clears a sub-ledger task's {item, ledger} wait; the sub-ledger's owner is woken, not the parent's", level: "core",
  config: { roots: ["{{DIR2}}"] }, module_only: [],
  steps: [
    { label: "open", now: 8, lines2: 2, expect: { wakes: [] } },
    { label: "answered", now: 12, lines2: 3, expect: { wakes: [{ kind: "cleared-wait", to: "backend:G1", subject: "G1.A" }] } },
  ] }, [goal(0, "G1"), task(1, "G1.A"), wait(2, "G1.A", { item: "I1", ledger: "{{DIR2}}" })],
  [goal(0, "G1"), mk(3, "backend", "OwnerItemQueued", { item: "I1", class: "identity", text: "tap" }), mk(10, "lead", "OwnerItemAnswered", { item: "I1", choice: "yes" })]);

// 4. A hold with an end and no other line: deadline at the end, clock only.
add({ id: 4, name: "hold-deadline", title: "A hold with end T and no other line gives a deadline at T, driven by the clock only", level: "core", module_only: [],
  steps: [
    { label: "before", now: 60, expect: { wakes: [], next_deadline: at(120) } },
    { label: "after", now: 121, expect: { wakes: [{ kind: "deadline", to: "backend:G1" }] } },
  ] }, [goal(0, "G1"), mk(1, "backend", "HoldSet", { scope: "G1", end: at(120) })]);

// 5. An at wait already past when the module starts.
add({ id: 5, name: "at-wait-past", title: "An at wait already past when the module starts is a reason at once; since is the at time", level: "core", module_only: [],
  steps: [{ label: "start", now: 100, expect: { wakes: [{ kind: "cleared-wait", to: "backend:G1", subject: "G1.A", since: at(30) }] } }],
}, [goal(0, "G1"), task(1, "G1.A"), wait(2, "G1.A", { at: at(30) })]);

// 6. Module down 2 h: 5 reasons open meanwhile, 2 close: exactly 3 sends at restart.
{
  const l = [goal(0, "G1"), ...gate("G1", 5, 1)];
  for (let i = 1; i <= 5; i++) l.push(done(10 + i, `G1.D${i}`));
  l.push(ready(70, "G1.W1"), ready(80, "G1.W2"));
  add({ id: 6, name: "module-down-2h", title: "The module is down 2 h; 5 reasons open meanwhile and 2 close: exactly 3 sends at restart", level: "core+module", module_only: [],
    steps: [{ label: "up", now: 5, lines: 16, expect: { wakes: [] } }, { label: "restart", now: 130, expect: { n_wakes: 3 } }],
    module: { expect: { total: 1, messages: [{ kind: "new", keys: 3 }] } } }, l);
}

// 7. state.json lost: every open reason sent once, none twice in the next 30 min.
{
  const l = [goal(0, "G1"), ...gate("G1", 4, 1)];
  for (let i = 1; i <= 4; i++) l.push(done(10 + i, `G1.D${i}`));
  const st = [{ label: "s0", now: 20, expect: { n_wakes: 4 } }, { label: "lost", now: 21, expect: { n_wakes: 4 } }, { label: "s2", now: 30, expect: { n_wakes: 4 } }, { label: "s3", now: 40, expect: { n_wakes: 4 } }, { label: "s4", now: 50, expect: { n_wakes: 4 } }];
  add({ id: 7, name: "state-lost", title: "state.json is lost: every open reason is sent once, none twice in the next 30 min", level: "core+module", module_only: [], steps: st,
    module: { ops: { lost: "lose-state" }, expect: { total: 2, messages: [{ kind: "new", keys: 4 }, { kind: "new", keys: 4 }] } } }, l);
}

// 8. Ledger rewritten with identical lines and a new inode.
add({ id: 8, name: "rewrite-same-lines", title: "The ledger is rewritten with identical lines and a new inode: 0 new keys", level: "core+module", module_only: [],
  steps: [{ label: "a", now: 20, expect: { n_wakes: 1 } }, { label: "b", now: 21, rewrite: true, expect: { same_keys_as: "a" } }],
  module: { expect: { total: 1 } } }, [goal(0, "G1"), task(1, "G1.A"), task(1, "G1.D"), wait(2, "G1.A", { task: "G1.D" }), done(10, "G1.D")]);

// 9. Lines lost, then restored (F46): hold, then 0 new keys and 0 re-sends.
{
  const l: Ln[] = [goal(0, "G1"), task(1, "G1.A"), task(1, "G1.D"), wait(2, "G1.A", { task: "G1.D" })];
  for (let i = 0; i < 60; i++) l.push(note(3 + i * 0.1));
  l.push(done(20, "G1.D"));
  add({ id: 9, name: "lines-lost-restored", title: "The ledger shrinks by 40 lines, then the lines come back (F46): hold during the loss, then 0 new keys and 0 re-sends", level: "core+module", module_only: [],
    steps: [
      { label: "ok", now: 30, anchor: true, expect: { mode: "deliver", n_wakes: 1 } },
      { label: "lost", now: 31, tamper: "truncate:40", expect: { mode: "hold", n_wakes: 0 } },
      { label: "restored", now: 32, tamper: "restore", expect: { mode: "deliver", same_keys_as: "ok" } },
    ], module: { expect: { total: 2, kinds: { new: 1, hold: 1 } } } }, l);
}

// 10. Backend A's TaskDone clears backend B's wait: only B is woken.
add({ id: 10, name: "wrong-agent", title: "Backend A's TaskDone clears backend B's wait: only B is woken", level: "core", module_only: [],
  steps: [{ label: "s", now: 20, expect: { wakes: [{ kind: "cleared-wait", to: "backend:G2", subject: "G2.B" }] } }],
}, [goal(0, "G1"), goal(0, "G2"), task(1, "G1.A"), task(1, "G2.B"), wait(2, "G2.B", { task: "G1.A" }), done(10, "G1.A")]);

// 11. No owner for backend:G9.
add({ id: 11, name: "no-owner", title: "No owner for backend:G9 and no label: the core names the role; the module sends one leader line 'no live agent' and does not retry", level: "core",
  module_only: ["one leader line 'no live agent for backend:G9', no retry loop: needs Paseo agent resolution (module)"],
  steps: [{ label: "s", now: 20, expect: { wakes: [{ kind: "cleared-wait", to: "backend:G9", subject: "G9.A" }] } }],
}, [goal(0, "G9"), task(1, "G9.A"), task(1, "G9.D"), wait(2, "G9.A", { task: "G9.D" }), done(10, "G9.D")]);

// 12. Mid-turn: a second reason during the turn waits until the turn ends, then goes as one batch.
add({ id: 12, name: "mid-turn-batch", title: "The target is mid-turn: a second reason during that turn waits until the turn ends, then goes as one batch", level: "core+module",
  module_only: ["the send uses activeTurnBehavior 'queue' (never steer or interrupt): a Paseo API property of the module"],
  steps: [{ label: "a", now: 1, lines: 9, expect: { n_wakes: 1 } }, { label: "b", now: 3, lines: 10, expect: { n_wakes: 2 } }, { label: "turn-end", now: 5, expect: { n_wakes: 2 } }],
  module: { expect: { total: 2, messages: [{ kind: "new", keys: 1 }, { kind: "new", keys: 1 }] } } },
  [goal(0, "G1"), task(0, "G1.A"), task(0, "G1.X"), wait(0, "G1.A", { task: "G1.X" }), task(0, "G1.B"), task(0, "G1.Y"), wait(0, "G1.B", { task: "G1.Y" }), done(0.5, "G1.X"), note(0.6, "lead"), mk(2, "lead", "TaskDone", { task: "G1.Y", check: "ok" }), note(4)]);

// 13. 50 reasons for one agent in 1 min: one message with 50 lines.
{
  const l: Ln[] = [goal(0, "G1"), task(1, "G1.GATE")];
  for (let i = 1; i <= 50; i++) { l.push(task(1, `G1.W${i}`)); l.push(wait(2, `G1.W${i}`, { task: "G1.GATE" })); }
  l.push(done(10, "G1.GATE"));
  add({ id: 13, name: "fifty-reasons", title: "50 reasons for one agent in 1 min: one message with 50 lines", level: "core+module",
    module_only: ["the 64 KiB cap with '+N more: ens wakes' is the module's text builder"],
    steps: [{ label: "s", now: 11, expect: { n_wakes: 50 } }], module: { expect: { total: 1, messages: [{ kind: "new", keys: 50 }] } } }, l);
}

// 14. A reason still open after its one reminder: one leader line at about 60 min, then silence.
{
  const st: Step[] = [];
  for (let m = 12; m <= 190; m += 6) st.push({ label: `t${m}`, now: m, expect: { n_wakes: 1 } });
  add({ id: 14, name: "reminder-then-leader", title: "A reason still open after its one reminder: one leader line at about 60 min, then silence until it closes", level: "core+module", module_only: [],
    steps: st, module: { expect: { total: 3, kinds: { new: 1, reminder: 1, escalation: 1 } } } },
    [goal(0, "G1"), task(1, "G1.A"), task(1, "G1.D"), wait(2, "G1.A", { task: "G1.D" }), done(10, "G1.D")]);
}

// 15. The backend re-waits a cleared task on an at wait: the key closes with no reminder; a new key opens at the at time.
add({ id: 15, name: "rewait-at", title: "The backend re-waits a cleared task on {at: +2h}: the key closes, no reminder; a new key opens at +2 h", level: "core+module", module_only: [],
  steps: [{ label: "open", now: 10, lines: 5, expect: { n_wakes: 1 } }, { label: "closed", now: 25, expect: { wakes: [] } }, { label: "later", now: 135, expect: { wakes: [{ kind: "cleared-wait", subject: "G1.A", since: at(130) }] } }],
  module: { expect: { total: 2, kinds: { new: 2 } } } },
  [goal(0, "G1"), task(1, "G1.A"), task(1, "G1.D"), wait(2, "G1.A", { task: "G1.D" }), done(9, "G1.D"), wait(15, "G1.A", { at: at(130) })]);

// 16. A time-backwards line.
add({ id: 16, name: "time-backwards", title: "A line whose ts is 10 min earlier than the line before it: reasons open and close by ledger position, never out of order", level: "core", module_only: [],
  steps: [{ label: "waiting", now: 31, lines: 4, expect: { wakes: [] } }, { label: "back", now: 32, expect: { wakes: [{ kind: "cleared-wait", to: "backend:G1", subject: "G1.A" }] } }],
}, [goal(0, "G1"), task(1, "G1.A"), task(1, "G1.D"), wait(30, "G1.A", { task: "G1.D" }), done(20, "G1.D")]);

// 17. 397 legacy bad lines.
{
  const raw: string[] = [];
  const l: Ln[] = [goal(0, "G1")];
  for (let i = 0; i < 100; i++) { l.push(task(1, `G1.L${i}`)); l.push(wait(2, `G1.L${i}`, `waiting for the owner to look at item ${i}`)); }
  for (let i = 0; i < 100; i++) l.push(mk(3, "backend", "OldEvent" + i, { x: i }));
  for (let i = 0; i < 397; i++) raw.push(i2(i));
  function i2(k: number): string { return k % 3 === 0 ? `not json ${k}` : k % 3 === 1 ? `{"ts":"2026-12-19T10:03:00+05:30"}` : `{"ts":"bad","ev":"TaskDone"`; }
  add({ id: 17, name: "legacy-bad-lines", title: "397 legacy bad-line rows and untyped waits: no crash, no reason from a legacy untyped wait", level: "core", module_only: [],
    steps: [{ label: "s", now: 60, expect: { wakes: [] } }], bad_raw: raw } as any, l);
}

// 18. wake off and shadow.
add({ id: 18, name: "mode-off-shadow", title: "\"wake\":\"off\" gives mode off and the module sends nothing; \"shadow\" logs and sends nothing", level: "core+module", config_exact: true, module_only: [],
  steps: [
    { label: "off", now: 20, config: {}, expect: { mode: "off" } },
    { label: "shadow", now: 21, config: { wake: "shadow" }, expect: { mode: "shadow" } },
  ], module: { expect: { total: 0 } } }, [goal(0, "G1"), task(1, "G1.A"), task(1, "G1.D"), wait(2, "G1.A", { task: "G1.D" }), done(10, "G1.D")]);

// 19. Target in error.
add({ id: 19, name: "target-error", title: "The target agent is in error: the in-flight marker clears at once, one leader line 'no live agent for <role>', no retry loop", level: "core",
  module_only: ["the in-flight marker, the leader line and the no-retry rule need the module's agent status input from Paseo"],
  steps: [{ label: "s", now: 20, agents: { [AG]: "error" }, expect: { wakes: [{ kind: "cleared-wait", to: "backend:G1", subject: "G1.A" }] } }],
}, [goal(0, "G1"), task(1, "G1.A"), task(1, "G1.D"), wait(2, "G1.A", { task: "G1.D" }), done(10, "G1.D")]);

// 20. Daemon restart with a queued wake.
add({ id: 20, name: "daemon-restart", title: "Daemon restart with a queued wake: at module start the in-flight key is sent again at once, not at the 30 min reminder", level: "core+module", module_only: [],
  steps: [{ label: "sent", now: 11, expect: { n_wakes: 1 } }, { label: "restart", now: 12, expect: { n_wakes: 1 } }, { label: "later", now: 14, expect: { n_wakes: 1 } }],
  module: { ops: { restart: "restart" }, expect: { total: 2, messages: [{ kind: "new", keys: 1 }, { kind: "new", keys: 1 }] } } },
  [goal(0, "G1"), task(1, "G1.A"), task(1, "G1.D"), wait(2, "G1.A", { task: "G1.D" }), done(10, "G1.D")]);

// 21. ens verify fails: hold; one leader line; no other sends; resumes when verify passes.
{
  const l: Ln[] = [goal(0, "G1"), task(1, "G1.A"), task(1, "G1.D"), wait(2, "G1.A", { task: "G1.D" }), done(10, "G1.D"), task(11, "G1.B"), task(11, "G1.E"), wait(12, "G1.B", { task: "G1.E" })];
  add({ id: 21, name: "verify-fails-hold", title: "ens verify fails: mode hold, one leader line, no other sends; normal sending resumes when verify passes", level: "core+module", module_only: [],
    steps: [
      { label: "ok", now: 20, anchor: true, expect: { mode: "deliver", n_wakes: 1 } },
      { label: "altered", now: 21, tamper: "alter:5", expect: { mode: "hold", n_wakes: 0 } },
      { label: "altered2", now: 22, expect: { mode: "hold", n_wakes: 0 } },
      { label: "restored", now: 23, tamper: "restore", expect: { mode: "deliver", n_wakes: 1 } },
    ], module: { expect: { total: 2, kinds: { new: 1, hold: 1 } } } }, l);
}

// 22. Mac-parked worker.
add({ id: 22, name: "job-runner-parked-worker", title: "A worker with a live job-runner process and Paseo status idle gives no run-finished (the module reports it as running)", level: "core",
  module_only: ["the /proc test for a live job-runner process that reports 'running' is the module's (the job-runner waiter check)"],
  steps: [
    { label: "idle", now: 30, agents: { [AG]: "idle" }, expect: { wakes: [{ kind: "run-finished", to: "backend:G1" }] } },
    { label: "job-runner-parked", now: 31, agents: { [AG]: "running" }, expect: { wakes: [] } },
  ] }, [goal(0, "G1"), task(1, "G1.A"), start(2, "G1.A", "r1", AG)]);

// 23. Capacity park.
add({ id: 23, name: "capacity-park", title: "A cleared wait while the owner has an open run at its limit is sent once with parked run-limit, no reminder; when the run ends, run-finished carries the wait again", level: "core+module", module_only: [],
  steps: [
    { label: "parked", now: 20, agents: { [AG]: "running" }, expect: { wakes: [{ kind: "cleared-wait", to: "backend:G1", subject: "G1.B", parked: "run-limit" }] } },
    { label: "p2", now: 55, agents: { [AG]: "running" }, expect: { n_wakes: 1 } },
    { label: "p3", now: 70, agents: { [AG]: "running" }, expect: { n_wakes: 1 } },
    { label: "run-ends", now: 100, agents: { [AG]: "idle" }, expect: { wakes: [{ kind: "cleared-wait", subject: "G1.B", parked: "run-limit" }, { kind: "run-finished" }] } },
  ], module: { expect: { total: 2, messages: [{ kind: "new", keys: 1 }, { kind: "new", keys: 1, carried: 1 }] } } },
  [goal(0, "G1"), task(1, "G1.A"), start(2, "G1.A", "r1", AG), task(3, "G1.B"), task(3, "G1.C"), wait(4, "G1.B", { task: "G1.C" }), done(10, "G1.C")]);

// 24. Command routing.
add({ id: 24, name: "cmd-routing", title: "CmdHold scope task:G3.IA5 goes to backend:G3; a CmdFeedback with no goal, scope or task is unrouted and the module sends nothing", level: "core+module", module_only: [],
  steps: [{ label: "s", now: 20, expect: { wakes: [{ kind: "cmd", to: "backend:G3" }, { kind: "cmd", to: "unrouted" }] } }],
  module: { expect: { total: 1, messages: [{ kind: "new", to: "backend:G3", keys: 1 }] } } },
  [goal(0, "G3"), task(1, "G3.IA5"), mk(5, "lead", "CmdHold", { scope: "task:G3.IA5", end: at(600), now: true }), mk(6, "lead", "CmdFeedback", { text: "the owner said something with no goal" })]);

// ------------------------------------------------------------------------------------------------------------- write
const outDir = path.resolve(process.argv[2] ?? fileURLToPath(new URL("./injected", import.meta.url)));
fs.mkdirSync(outDir, { recursive: true });
for (const { c, ledger, ledger2 } of out) {
  const dir = path.join(outDir, `${String(c.id).padStart(2, "0")}-${c.name}`);
  fs.mkdirSync(dir, { recursive: true });
  const bad: string[] = (c as any).bad_raw ?? [];
  delete (c as any).bad_raw;
  for (const s of c.steps) (s as any).now = at(s.now);
  fs.writeFileSync(path.join(dir, "case.json"), JSON.stringify(c, null, 1) + "\n");
  fs.writeFileSync(path.join(dir, "ledger.jsonl"), ledger.map((x) => JSON.stringify(x)).join("\n") + "\n" + bad.map((b) => b + "\n").join(""));
  if (ledger2) fs.writeFileSync(path.join(dir, "ledger2.jsonl"), ledger2.map((x) => JSON.stringify(x)).join("\n") + "\n");
}
process.stdout.write(`${out.length} cases written to ${outDir}\n`);
