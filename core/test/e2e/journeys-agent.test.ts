// Agent journeys A1-A6, from OPSPEC section 5.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { FIXTURES, L, LEAD, ago, anomalies, append, check, codes, ens, find, ledgerBytes, line, must, readLedger, skip, stateJson, tmp, withLedger } from "../helpers.ts";

const tick = (m = 1) => L(m, "BackendTick", { runs: 0, ready: 0, waiting_owner: 0 });
const task = (m: number, t: string) => L(m, "TaskAdded", { task: t, goal: t.split(".")[0] });
const waiting = (m: number, t: string, on: unknown, legacy = false) => L(m, "TaskWaiting", { task: t, on }, legacy);

describe("A1 backend run lifecycle", { skip }, () => {
  it("open-run after budget_min, gone after RunEnded", () => {
    const d = withLedger([task(60, "G1.A"), L(40, "TaskStarted", { task: "G1.A", run: "r1", agent: "agent-1", budget_min: 30 }), tick()]);
    const r = check(d);
    assert.equal(r.code, 1);
    assert.equal(find(r, "open-run", "G1.A").length, 1, r.out);
    must(d, "RunEnded", { task: "G1.A", run: "r1", status: "done" });
    assert.ok(!codes(check(d)).includes("open-run"));
  });

  it("no open-run at 29 minutes of a 30 minute budget; open-run at 31", () => {
    const young = withLedger([task(40, "G1.A"), L(29, "TaskStarted", { task: "G1.A", run: "r1", agent: "agent-1", budget_min: 30 }), tick()]);
    assert.ok(!codes(check(young)).includes("open-run"));
    const old = withLedger([task(40, "G1.A"), L(31, "TaskStarted", { task: "G1.A", run: "r1", agent: "agent-1", budget_min: 30 }), tick()]);
    assert.ok(codes(check(old)).includes("open-run"));
  });

  it("without budget_min the limit is --run-minutes, default 120", () => {
    const d = withLedger([task(200, "G1.A"), L(100, "TaskStarted", { task: "G1.A", run: "r1", agent: "agent-1" }), tick()]);
    assert.ok(!codes(check(d)).includes("open-run"), "100 min < 120 default");
    assert.ok(codes(check(d, ["--run-minutes", "60"])).includes("open-run"), "100 min > 60");
    const long = withLedger([task(300, "G1.A"), L(130, "TaskStarted", { task: "G1.A", run: "r1", agent: "agent-1" }), tick()]);
    assert.ok(codes(check(long)).includes("open-run"), "130 min > 120 default");
    assert.ok(!codes(check(long, ["--run-minutes", "200"])).includes("open-run"));
  });

  it("budget_min wins over --run-minutes", () => {
    const d = withLedger([task(100, "G1.A"), L(50, "TaskStarted", { task: "G1.A", run: "r1", agent: "agent-1", budget_min: 30 }), tick()]);
    assert.ok(codes(check(d, ["--run-minutes", "500"])).includes("open-run"));
  });

  it("each end line (RunEnded, RunLost, RunError, RunStopped) closes the run", () => {
    for (const [ev, extra] of [["RunEnded", { status: "failed" }], ["RunLost", {}], ["RunError", {}], ["RunStopped", {}]] as const) {
      const d = withLedger([task(100, "G1.A"), L(60, "TaskStarted", { task: "G1.A", run: "r1", agent: "agent-1", budget_min: 10 }), tick()]);
      assert.ok(codes(check(d)).includes("open-run"), ev);
      must(d, ev, { task: "G1.A", run: "r1", ...extra });
      assert.ok(!codes(check(d)).includes("open-run"), ev);
    }
  });

  it("a second run of the same task is tracked separately", () => {
    const d = withLedger([
      task(200, "G1.A"),
      L(150, "TaskStarted", { task: "G1.A", run: "r1", agent: "agent-1", budget_min: 10 }),
      L(140, "RunEnded", { task: "G1.A", run: "r1", status: "failed" }),
      L(5, "TaskStarted", { task: "G1.A", run: "r2", agent: "agent-2", budget_min: 10 }),
      tick(),
    ]);
    assert.ok(!codes(check(d)).includes("open-run"), "r1 ended, r2 is young");
  });

  it("stale-backend: a run is open and the backend's last line is older than 40 minutes", () => {
    const stale = withLedger([task(100, "G1.A"), L(50, "TaskStarted", { task: "G1.A", run: "r1", agent: "agent-1", budget_min: 500 })]);
    const r = check(stale);
    assert.equal(r.code, 1);
    assert.equal(find(r, "stale-backend").length, 1);
    const fresh = withLedger([task(100, "G1.A"), L(39, "TaskStarted", { task: "G1.A", run: "r1", agent: "agent-1", budget_min: 500 })]);
    assert.ok(!codes(check(fresh)).includes("stale-backend"));
    const idle = withLedger([task(100, "G1.A"), L(90, "TaskStarted", { task: "G1.A", run: "r1", agent: "agent-1", budget_min: 500 }), L(85, "RunEnded", { task: "G1.A", run: "r1", status: "done" })]);
    assert.ok(!codes(check(idle)).includes("stale-backend"), "no open run, no stale-backend");
  });

  it("a lead line is not a backend line for stale-backend", () => {
    const d = withLedger([task(100, "G1.A"), L(60, "TaskStarted", { task: "G1.A", run: "r1", agent: "agent-1", budget_min: 500 }), LEAD(1, "CmdSet", { key: "k", value: 1, owner_words: "set k" })]);
    assert.ok(codes(check(d)).includes("stale-backend"));
  });

  it("old-item: sent more than 24 h ago and still open is a warning; answered is not", () => {
    const base = [L(1700, "OwnerItemQueued", { item: "I1", kind: "decision", title: "t", place: "p", minutes: 1 }), L(1500, "OwnerItemSent", { item: "I1" })];
    const r = check(withLedger(base));
    assert.equal(r.code, 0, "warn only");
    const hit = find(r, "old-item", "I1");
    assert.equal(hit.length, 1);
    assert.equal(hit[0].severity, "warn");
    const young = check(withLedger([L(1700, "OwnerItemQueued", { item: "I1", kind: "decision", title: "t", place: "p", minutes: 1 }), L(1300, "OwnerItemSent", { item: "I1" })]));
    assert.ok(!codes(young).includes("old-item"), "23 hours");
    const answered = check(withLedger([...base, L(100, "OwnerItemAnswered", { item: "I1" })]));
    assert.ok(!codes(answered).includes("old-item"));
  });
});

describe("A2 typed waits clear exactly when their condition holds", { skip }, () => {
  const cleared = (d: string) => find(check(d), "cleared-wait", "G1.A").length > 0;
  const head = [task(300, "G1.A"), task(300, "G1.B")];

  it("task: cleared by a later TaskDone only", () => {
    const d = withLedger([...head, waiting(100, "G1.A", { task: "G1.B" })]);
    assert.ok(!cleared(d));
    must(d, "TaskReady", { task: "G1.B" });
    assert.ok(!cleared(d));
    must(d, "TaskDone", { task: "G1.B", check: "tests pass" });
    assert.ok(cleared(d));
  });

  it("task: a TaskDone before the wait does not count", () => {
    const d = withLedger([...head, L(200, "TaskDone", { task: "G1.B", check: "c" }), waiting(100, "G1.A", { task: "G1.B" })]);
    assert.ok(!cleared(d));
  });

  it("item: cleared by OwnerItemAnswered or OwnerItemWithdrawn, not by Sent", () => {
    for (const ev of ["OwnerItemAnswered", "OwnerItemWithdrawn"]) {
      const d = withLedger([...head, L(200, "OwnerItemQueued", { item: "I2", kind: "manual", title: "t", place: "p", minutes: 1 }), waiting(100, "G1.A", { item: "I2" })]);
      must(d, "OwnerItemSent", { item: "I2" });
      assert.ok(!cleared(d), "sent is not enough");
      if (ev === "OwnerItemAnswered") {
        const ans = must(d, "CmdAnswer", { item: "I2", choice: "a", owner_words: "a" }, "lead");
        must(d, ev, { item: "I2", cmd_ts: ans.ts });
      } else must(d, ev, { item: "I2" });
      assert.ok(cleared(d), ev);
    }
  });

  it("run: cleared by any end line of that run", () => {
    for (const [ev, extra] of [["RunEnded", { status: "done" }], ["RunLost", {}], ["RunError", {}], ["RunStopped", {}]] as const) {
      const d = withLedger([...head, L(200, "TaskStarted", { task: "G1.B", run: "r1", agent: "agent-1", budget_min: 999 }), waiting(100, "G1.A", { run: "G1.B/r1" }), tick()]);
      assert.ok(!cleared(d), `${ev}: open`);
      must(d, ev, { task: "G1.B", run: "r1", ...extra });
      assert.ok(cleared(d), ev);
    }
  });

  it("run: the end of a different run does not clear it", () => {
    const d = withLedger([...head, L(200, "TaskStarted", { task: "G1.B", run: "r2", agent: "agent-1", budget_min: 999 }), waiting(100, "G1.A", { run: "G1.B/r2" }), tick()]);
    must(d, "RunEnded", { task: "G1.B", run: "r1", status: "done" });
    assert.ok(!cleared(d));
  });

  it("at: clear once now is at or past the time", () => {
    assert.ok(!cleared(withLedger([...head, waiting(100, "G1.A", { at: ago(-60) })])), "an hour away");
    assert.ok(cleared(withLedger([...head, waiting(100, "G1.A", { at: ago(2) })])), "two minutes ago");
  });

  it("at: the offset is honoured, not the wall-clock digits", () => {
    // 30 minutes from now written in UTC-12 and in UTC+14: digits differ by 26 hours.
    for (const off of [-720, 0, 840]) {
      assert.ok(!cleared(withLedger([...head, waiting(100, "G1.A", { at: ago(-30, off) })])), `future at offset ${off}`);
      assert.ok(cleared(withLedger([...head, waiting(100, "G1.A", { at: ago(2, off) })])), `past at offset ${off}`);
    }
  });

  it("file: cleared when the file exists and was modified after the wait was recorded", () => {
    const d = withLedger([...head, waiting(10, "G1.A", { file: "out/flag.txt" })]);
    assert.ok(!cleared(d), "missing file");
    fs.mkdirSync(path.join(d, "out"));
    const f = path.join(d, "out", "flag.txt");
    fs.writeFileSync(f, "x");
    const old = new Date(Date.now() - 20 * 60000);
    fs.utimesSync(f, old, old);
    assert.ok(!cleared(d), "file older than the wait does not count");
    const fresh = new Date(Date.now() - 2 * 60000);
    fs.utimesSync(f, fresh, fresh);
    assert.ok(cleared(d), "modified after the wait");
  });

  it("note: cleared by a later Note carrying every given key with the same value", () => {
    const d = withLedger([...head, L(200, "Note", { kind: "ping", tag: "a" }), waiting(100, "G1.A", { note: { kind: "ping", tag: "a" } })]);
    assert.ok(!cleared(d), "earlier note does not count");
    must(d, "Note", { kind: "ping", tag: "b" });
    assert.ok(!cleared(d), "different value");
    must(d, "Note", { kind: "ping" });
    assert.ok(!cleared(d), "missing key");
    must(d, "Note", { kind: "other", tag: "a" });
    assert.ok(!cleared(d), "different kind");
    must(d, "Note", { kind: "ping", tag: "a", extra: 1 });
    assert.ok(cleared(d), "superset of fields");
  });

  it("owner: never clears by itself and is reported as a warning", () => {
    // a bare owner wait only exists on legacy lines now: append rejects it
    const d = withLedger([...head, L(200, "OwnerItemQueued", { item: "I2", kind: "manual", title: "t", place: "p", minutes: 1 }), waiting(100, "G1.A", { owner: "needs the human" }, true), L(50, "OwnerItemAnswered", { item: "I2" })]);
    const r = check(d);
    assert.ok(!cleared(d));
    const w = anomalies(r).filter((a) => /^untyped(-owner)?-wait$/.test(a.code));
    assert.equal(w.length, 1, r.out);
    assert.equal(w[0].severity, "warn");
    assert.ok(w[0].subject.includes("G1.A"));
  });

  it("array of waits: every one must hold", () => {
    const d = withLedger([...head, L(200, "OwnerItemQueued", { item: "I2", kind: "manual", title: "t", place: "p", minutes: 1 }), waiting(100, "G1.A", [{ task: "G1.B" }, { item: "I2" }])]);
    must(d, "TaskDone", { task: "G1.B", check: "c" });
    assert.ok(!cleared(d), "one of two");
    const ans = must(d, "CmdAnswer", { item: "I2", choice: "a", owner_words: "a" }, "lead");
    must(d, "OwnerItemAnswered", { item: "I2", cmd_ts: ans.ts });
    assert.ok(cleared(d), "both");
  });

  it("append accepts typed waits of every kind", () => {
    const d = tmp();
    for (const on of [{ task: "G1.B" }, { item: "I1" }, { run: "G1.B/r1" }, { at: ago(-5) }, { file: "a.txt" }, { file: "sub/a.txt" }, { note: { kind: "k" } }, [{ owner: "x" }, { item: "I1" }], [{ task: "G1.B" }, { item: "I1" }]]) {
      const r = append(d, "TaskWaiting", { task: "G1.A", on });
      assert.equal(r.code, 0, `${JSON.stringify(on)}: ${r.err}`);
    }
  });

  it("append rejects a file wait that leaves ENS_DIR (.., absolute, symlink)", () => {
    const d = tmp();
    const outside = tmp("outside");
    fs.writeFileSync(path.join(outside, "secret.txt"), "s");
    fs.symlinkSync(outside, path.join(d, "link"));
    fs.symlinkSync(path.join(outside, "secret.txt"), path.join(d, "file-link"));
    for (const file of ["../outside.txt", "a/../../outside.txt", path.join(outside, "secret.txt"), "link/secret.txt", "file-link"]) {
      const r = append(d, "TaskWaiting", { task: "G1.A", on: { file } });
      assert.equal(r.code, 2, `${file}: exit ${r.code}`);
      assert.match(r.err, /file|path|ENS_DIR|outside/i);
    }
    assert.equal(readLedger(d).length, 0, "nothing written");
  });

  it("append rejects malformed typed waits", () => {
    const d = tmp();
    for (const on of ["a string", {}, [], { task: "bad" }, { item: "x1" }, { run: "G1.A" }, { run: "G1.A/1" }, { at: "tomorrow" }, { at: 5 }, { unknown: "x" }, { task: "G1.B", item: "I1" }, [{ task: "G1.B" }, "str"], { note: "k" }, { note: {} }]) {
      const r = append(d, "TaskWaiting", { task: "G1.A", on });
      assert.equal(r.code, 2, `${JSON.stringify(on)}: exit ${r.code}`);
      assert.match(r.err, /\bon\b/);
    }
    assert.equal(readLedger(d).length, 0);
  });
});

describe("A3 wait cycles", { skip }, () => {
  it("a cycle over three tasks gives one wait-cycle error naming all three", () => {
    const d = tmp();
    for (const t of ["G1.A", "G1.B", "G1.C"]) must(d, "TaskAdded", { task: t, goal: "G1" });
    must(d, "TaskWaiting", { task: "G1.A", on: { task: "G1.B" } });
    must(d, "TaskWaiting", { task: "G1.B", on: { task: "G1.C" } });
    assert.ok(!codes(check(d)).includes("wait-cycle"), "a chain is not a cycle");
    must(d, "TaskWaiting", { task: "G1.C", on: { task: "G1.A" } });
    const r = check(d);
    assert.equal(r.code, 1);
    const hit = find(r, "wait-cycle");
    assert.equal(hit.length, 1, r.out);
    assert.equal(hit[0].severity, "error");
    const text = r.out.split("\n").find((l) => l.includes("wait-cycle")) ?? "";
    for (const t of ["G1.A", "G1.B", "G1.C"]) assert.ok(text.includes(t), `${t} named in: ${text}`);
  });

  it("a cycle through deps of open tasks is found, a dependency on a done task is not", () => {
    const cyc = withLedger([L(5, "TaskAdded", { task: "G1.A", goal: "G1", deps: ["G1.B"] }), L(4, "TaskAdded", { task: "G1.B", goal: "G1", deps: ["G1.A"] })]);
    assert.equal(find(check(cyc), "wait-cycle").length, 1);
    const ok = withLedger([L(5, "TaskAdded", { task: "G1.B", goal: "G1" }), L(4, "TaskDone", { task: "G1.B", check: "c" }), L(3, "TaskAdded", { task: "G1.A", goal: "G1", deps: ["G1.B"] })]);
    assert.ok(!codes(check(ok)).includes("wait-cycle"));
  });

  it("two separate cycles are reported separately", () => {
    const d = withLedger([
      ...["G1.A", "G1.B", "G2.A", "G2.B"].map((t) => task(10, t)),
      waiting(9, "G1.A", { task: "G1.B" }),
      waiting(9, "G1.B", { task: "G1.A" }),
      waiting(9, "G2.A", { task: "G2.B" }),
      waiting(9, "G2.B", { task: "G2.A" }),
    ]);
    assert.equal(find(check(d), "wait-cycle").length, 2);
  });
});

describe("A4 role violations", { skip }, () => {
  const cases: [string, string, object, "lead" | "backend" | undefined][] = [
    ["lead writes TaskDone", "TaskDone", { task: "G1.A", check: "c" }, "lead"],
    ["lead writes GoalAdded", "GoalAdded", { goal: "G1" }, "lead"],
    ["lead writes Note", "Note", { kind: "k" }, "lead"],
    ["lead writes CmdDone", "CmdDone", { cmd_ts: "2026-01-01T00:00:00+00:00" }, "lead"],
    ["lead writes CmdRefused", "CmdRefused", { cmd_ts: "2026-01-01T00:00:00+00:00", why: "w" }, "lead"],
    ["backend writes CmdGoal", "CmdGoal", { text: "t" }, "backend"],
    ["default by (backend) writes CmdGoal", "CmdGoal", { text: "t" }, undefined],
    ["backend writes CmdHold", "CmdHold", { scope: "all", end: "2099-01-01T00:00:00+00:00", now: true }, "backend"],
    ["backend writes CmdAnswer", "CmdAnswer", { item: "I1", choice: "a", owner_words: "a" }, "backend"],
    ["backend writes CmdFeedback", "CmdFeedback", { text: "t" }, "backend"],
  ];
  for (const [name, ev, body, by] of cases) {
    it(`${name}: exit 2 and nothing written`, () => {
      const d = tmp();
      const r = append(d, ev, body, by);
      assert.equal(r.code, 2, r.err);
      assert.ok(r.err.trim().length > 0, "reason on stderr");
      assert.equal(readLedger(d).length, 0);
      assert.equal(ledgerBytes(d), 0);
    });
  }

  it("a rejection leaves an existing ledger byte-identical", () => {
    const d = withLedger([L(5, "GoalAdded", { goal: "G1" })]);
    const before = fs.readFileSync(path.join(d, "ledger.jsonl"));
    assert.equal(append(d, "TaskDone", { task: "G1.A", check: "c" }, "lead").code, 2);
    assert.deepEqual(fs.readFileSync(path.join(d, "ledger.jsonl")), before);
  });

  it("an unknown event and an invalid --by value are rejected", () => {
    const d = tmp();
    assert.equal(append(d, "NoSuchEvent", {}).code, 2);
    const r = ens(d, ["append", "GoalAdded", '{"goal":"G1"}', "--by", "owner"]);
    assert.notEqual(r.code, 0);
    assert.equal(readLedger(d).length, 0);
  });

  it("check flags events written by the wrong side in a hand-made ledger", () => {
    const d = withLedger([line(5, "lead", "TaskDone", { task: "G1.A", check: "c" }), line(4, "backend", "CmdGoal", { text: "t" })]);
    const r = check(d);
    assert.ok(anomalies(r).length > 0, "wrong-side events are flagged (code not fixed by the contract): " + r.out);
  });
});

describe("A5 drift is rejected with a reason naming the field", { skip }, () => {
  const rejected: [string, string, unknown, RegExp, ("lead" | "backend")?][] = [
    ["id instead of item", "OwnerItemAnswered", { id: "I5" }, /\bid\b|\bitem\b/],
    ["ids instead of item", "OwnerItemSent", { ids: ["I5"] }, /\bids\b|\bitem\b/],
    ["ts inside d", "GoalAdded", { goal: "G1", ts: "2026-12-18T10:00:00+05:30" }, /\bts\b/],
    ["clock time starting a note text", "Note", { kind: "k", text: "15:50: did the thing" }, /text/],
    ["clock time starting why", "GoalFailed", { goal: "G1", why: "9:05 gave up" }, /why/],
    ["clock time after leading space in note", "GoalAdded", { goal: "G1", note: "  07:30 started" }, /note/],
    ["clock time starting what", "Note", { kind: "k", what: "23:59 done" }, /what/],
    ["string on", "TaskWaiting", { task: "G1.A", on: "waiting for the owner" }, /\bon\b/],
    ["unknown field", "GoalAdded", { goal: "G1", bogus: 1 }, /bogus/],
    ["unknown field on a task", "TaskAdded", { task: "G1.A", goal: "G1", colour: "red" }, /colour/],
    ["missing required field", "GoalFailed", { goal: "G1" }, /why/],
    ["missing required kind", "Note", { text: "x" }, /kind/],
    ["wrong type: rank string", "GoalAdded", { goal: "G1", rank: "1" }, /rank/],
    ["wrong type: minutes string", "OwnerItemQueued", { item: "I1", kind: "manual", title: "t", place: "p", minutes: "5" }, /minutes/],
    ["wrong type: deps string", "TaskAdded", { task: "G1.A", goal: "G1", deps: "G1.B" }, /deps/],
    ["wrong type: deps element id", "TaskAdded", { task: "G1.A", goal: "G1", deps: ["nope"] }, /deps/],
    ["wrong type: agents", "RunArchived", { agents: "agent-1" }, /agents/],
    ["wrong type: now", "CmdHold", { scope: "x", end: "2099-01-01T00:00:00+00:00", now: "yes" }, /now/, "lead"],
    ["bad enum: status", "RunEnded", { task: "G1.A", run: "r1", status: "ok" }, /status/],
    ["bad enum: kind", "OwnerItemQueued", { item: "I1", kind: "other", title: "t", place: "p", minutes: 1 }, /kind/],
    ["bad goal id: lowercase", "GoalAdded", { goal: "g1" }, /goal/],
    ["bad goal id: no digits", "GoalAdded", { goal: "G" }, /goal/],
    ["bad goal id: a task id", "GoalDone", { goal: "G1.A" }, /goal/],
    ["bad goal id: trailing text", "GoalAdded", { goal: "G1x" }, /goal/],
    ["bad goal id: newline tail", "GoalAdded", { goal: "G1\n" }, /goal/],
    ["bad task id: goal only", "TaskReady", { task: "G1" }, /task/],
    ["bad task id: lowercase suffix", "TaskReady", { task: "G1.a" }, /task/],
    ["bad task id: dash", "TaskReady", { task: "G1.A-b" }, /task/],
    ["bad task id: empty suffix", "TaskReady", { task: "G1." }, /task/],
    ["bad run id", "RunLost", { task: "G1.A", run: "1" }, /run/],
    ["bad run id: capital", "RunLost", { task: "G1.A", run: "R1" }, /run/],
    ["bad run id: task/run form", "RunLost", { task: "G1.A", run: "G1.A/r1" }, /run/],
    ["bad item id: bare I", "OwnerItemSent", { item: "I" }, /item/],
    ["bad item id: lowercase", "OwnerItemSent", { item: "i5" }, /item/],
    ["bad item id: with suffix", "OwnerItemSent", { item: "I5a" }, /item/],
    ["bad task id inside deps", "TaskAdded", { task: "G1.A", goal: "G1", deps: ["G1"] }, /deps/],
    ["empty d for an event with required fields", "GoalAdded", {}, /goal/],
  ];
  for (const [name, ev, body, re, by] of rejected) {
    it(`${name}: exit 2, field named, nothing written`, () => {
      const d = tmp();
      const r = append(d, ev, body, by);
      assert.equal(r.code, 2, `exit ${r.code}; out=${r.out}`);
      assert.match(r.err, re);
      assert.equal(r.err.trim().split("\n").length, 1, "one-line reason");
      assert.equal(readLedger(d).length, 0);
    });
  }

  it("d must be a JSON object", () => {
    const d = tmp();
    for (const raw of ["[]", "null", '"str"', "5", "true", "{", "", "not json", '{"goal":"G1"} trailing']) {
      const r = append(d, "GoalAdded", raw);
      assert.equal(r.code, 2, `${JSON.stringify(raw)}: exit ${r.code}`);
    }
    assert.equal(readLedger(d).length, 0);
  });

  it("missing or surplus CLI arguments are refused and write nothing", () => {
    const d = tmp();
    for (const args of [["append"], ["append", "GoalAdded"], ["frobnicate"], []]) {
      const r = ens(d, args);
      assert.notEqual(r.code, 0, args.join(" "));
      assert.equal(r.signal, null);
    }
    assert.equal(readLedger(d).length, 0);
  });

  it("legitimate look-alikes are accepted", () => {
    const d = tmp();
    const ok: [string, object][] = [
      ["Note", { kind: "k", text: "retry by 15:50" }],
      ["Note", { kind: "k", text: "ratio 3:4 held" }],
      ["GoalAdded", { goal: "G12", text: "version 1:2 is fine" }],
      ["TaskAdded", { task: "G12.Abc9", goal: "G12" }],
      ["TaskAdded", { task: "G1.A1b", goal: "G1" }],
      ["RunLost", { task: "G1.A", run: "r0" }],
      ["OwnerItemSent", { item: "I007" }],
    ];
    for (const [ev, body] of ok) {
      const r = append(d, ev, body);
      assert.equal(r.code, 0, `${ev} ${JSON.stringify(body)}: ${r.err}`);
    }
  });

  it("the reason quotes at most 200 characters of input", () => {
    const d = tmp();
    const r = append(d, "GoalAdded", { goal: "G1", ["x".repeat(3000)]: 1 });
    assert.equal(r.code, 2);
    assert.ok(r.err.length < 1200, `stderr was ${r.err.length} chars`);
    assert.ok(!r.err.includes("x".repeat(250)));
  });
});

describe("A6 legacy replay", { skip }, () => {
  const copyFixture = () => {
    const d = tmp();
    fs.copyFileSync(path.join(FIXTURES, "legacy-ledger.jsonl"), path.join(d, "ledger.jsonl"));
    return d;
  };

  it("legacy problems are warnings, never errors", () => {
    const d = copyFixture();
    const r = check(d);
    const all = anomalies(r);
    assert.ok(all.filter((a) => a.code === "bad-line").every((a) => a.severity === "warn"), r.out);
    assert.ok(all.some((a) => a.code === "bad-line"), "the unparseable line is reported");
    assert.ok(all.filter((a) => a.severity === "error").every((a) => a.code === "idle-with-work" || a.code === "unsent-item"), "only the new semantic checks may error: " + r.out);
  });

  it("state tolerates legacy id/ids/string on and keeps bad lines with their numbers", () => {
    const d = copyFixture();
    const s = stateJson(d);
    assert.ok(Array.isArray(s.bad) || typeof s.bad === "object");
    const bad = JSON.stringify(s.bad);
    assert.ok(bad.includes("12"), "the not-json line is line 12");
    const text = JSON.stringify(s);
    assert.ok(text.includes("G1.A") && text.includes("I1"), "legacy lines still applied where their fields allow");
  });

  it("legacy lines then v lines: still no error; a later line without v is bypass", () => {
    const d = copyFixture();
    must(d, "Note", { kind: "after-switch" });
    must(d, "GoalAdded", { goal: "G3" });
    must(d, "TaskAdded", { task: "G3.A", goal: "G3", state: "ready" });
    const ok = check(d);
    assert.ok(!codes(ok).includes("bypass"));
    assert.ok(anomalies(ok).filter((a) => a.severity === "error").every((a) => a.code === "idle-with-work" || a.code === "unsent-item"), ok.out);
    // a writer that bypasses the tool: hand-written line without v
    fs.appendFileSync(path.join(d, "ledger.jsonl"), JSON.stringify({ ts: ago(0), by: "backend", ev: "Note", d: { kind: "sneaky" } }) + "\n");
    const r = check(d);
    assert.equal(r.code, 1);
    const hit = find(r, "bypass");
    assert.ok(hit.length >= 1, r.out);
    assert.equal(hit[0].severity, "error");
  });

  it("legacy lines only (no v anywhere) never raise bypass", () => {
    const d = copyFixture();
    assert.ok(!codes(check(d)).includes("bypass"));
  });

  it("a malformed line after the switch is an error-severity bad-line, a legacy one a warning", () => {
    const d = withLedger([L(10, "GoalAdded", { goal: "G1" }, true), L(9, "GoalAdded", { goal: "G2", bogus_field: 1 }, true), L(8, "GoalAdded", { goal: "G3" })]);
    const legacy = find(check(d), "bad-line");
    assert.equal(legacy.length, 1);
    assert.equal(legacy[0].severity, "warn", "invalid legacy line");
    const post = withLedger([L(10, "GoalAdded", { goal: "G1" }), L(9, "GoalAdded", { goal: "G2", bogus_field: 1 })]);
    const r = check(post);
    const hit = find(r, "bad-line");
    assert.equal(hit.length, 1);
    assert.equal(hit[0].severity, "error");
    assert.equal(r.code, 1);
  });

  it("untyped waits and legacy string on are warnings", () => {
    const d = withLedger([task(10, "G1.A"), waiting(9, "G1.A", "waiting for a thing")].map((l) => l.replace(',"v":1', "")));
    const r = check(d);
    assert.ok(codes(r).includes("untyped-wait"), r.out);
    assert.ok(anomalies(r).filter((a) => a.code === "untyped-wait").every((a) => a.severity === "warn"));
    assert.equal(r.code, 0, r.out);
  });
});
