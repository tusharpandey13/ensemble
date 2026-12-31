// Owner journeys O1-O5 (through the lead), from OPSPEC section 5.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { L, LEAD, ago, append, check, codes, ens, find, must, sectionOrder, sections, skip, statusesOf, stateJson, tmp, withLedger } from "../helpers.ts";

describe("owner journeys", { skip }, () => {
  it("O1 new goal: CmdGoal then GoalAdded + CmdDone leaves no pending command", () => {
    const d = tmp();
    const cmd = must(d, "CmdGoal", { text: "build the synthetic thing" }, "lead");
    // fresh pending command: not yet an anomaly (limit is 10 minutes)
    assert.equal(check(d).code, 0);
    assert.ok(!codes(check(d)).includes("pending-cmd"));
    must(d, "GoalAdded", { goal: "G1", cmd_ts: cmd.ts, text: "build the synthetic thing" });
    must(d, "CmdDone", { cmd_ts: cmd.ts });
    must(d, "TaskAdded", { task: "G1.A", goal: "G1", state: "running" });
    const r = check(d);
    assert.equal(r.code, 0, r.out);
    assert.ok(!codes(r).includes("pending-cmd"));
    assert.ok(JSON.stringify(stateJson(d)).includes("G1"));
  });

  it("O1 a command with no CmdDone becomes pending-cmd after 10 minutes, not before", () => {
    const young = withLedger([LEAD(9, "CmdRule", { quoted: "x" }), LEAD(4, "CmdGoal", { text: "x" })]);
    assert.ok(!codes(check(young)).includes("pending-cmd"), "9 minutes is within the limit, and 4 for a goal nobody accepted");
    assert.ok(codes(check(withLedger([LEAD(6, "CmdGoal", { text: "x" })]))).includes("pending-cmd"), "a goal nobody accepted: 5 minutes");
    const old = withLedger([LEAD(11, "CmdGoal", { text: "x" })]);
    const r = check(old);
    assert.equal(r.code, 1);
    const hit = find(r, "pending-cmd");
    assert.equal(hit.length, 1);
    assert.equal(hit[0].severity, "error");
  });

  it("O1 CmdRefused also settles a command", () => {
    const ts = ago(20);
    const d = withLedger([JSON.stringify({ ts, by: "lead", ev: "CmdGoal", d: { text: "x" }, v: 1 }), L(19, "CmdRefused", { cmd_ts: ts, why: "not now" })]);
    assert.ok(!codes(check(d)).includes("pending-cmd"));
  });

  it("O1 a CmdDone whose cmd_ts matches a different command does not settle this one", () => {
    const ts = ago(20);
    const d = withLedger([JSON.stringify({ ts, by: "lead", ev: "CmdGoal", d: { text: "x" }, v: 1 }), L(19, "CmdDone", { cmd_ts: ago(300) })]);
    assert.ok(codes(check(d)).includes("pending-cmd"));
  });

  it("O2 owner answers a card item: the waiting task shows cleared-wait until TaskReady", () => {
    const d = tmp();
    must(d, "GoalAdded", { goal: "G1" });
    must(d, "TaskAdded", { task: "G1.A", goal: "G1" });
    must(d, "OwnerItemQueued", { item: "I5", kind: "manual", class: "physical", title: "pick", place: "desk", minutes: 2 });
    must(d, "OwnerItemSent", { item: "I5" });
    must(d, "TaskWaiting", { task: "G1.A", on: { item: "I5" } });
    assert.equal(check(d).code, 0, "wait not cleared yet");
    const ans = must(d, "CmdAnswer", { item: "I5", choice: "a", owner_words: "a" }, "lead");
    assert.equal(check(d).code, 0, "lead's command alone does not clear the wait");
    must(d, "OwnerItemAnswered", { item: "I5", choice: "a", cmd_ts: ans.ts });
    must(d, "CmdDone", { cmd_ts: ans.ts });
    const r = check(d);
    assert.equal(r.code, 1);
    const hit = find(r, "cleared-wait", "G1.A");
    assert.equal(hit.length, 1, r.out);
    assert.equal(hit[0].severity, "error");
    must(d, "TaskReady", { task: "G1.A" });
    const after = check(d);
    assert.ok(!codes(after).includes("cleared-wait"));
    assert.deepEqual(codes(after), [], "a ready task with no run is no longer a check finding (idle-with-work is retired)");
    assert.ok(statusesOf(stateJson(d), "I5").has("answered"));
  });

  it("O2 TaskStarted or TaskCancelled after the clear also ends cleared-wait", () => {
    for (const [ev, body] of [["TaskStarted", { task: "G1.A", run: "r1", agent: "agent-1" }], ["TaskCancelled", { task: "G1.A" }]] as const) {
      const d = withLedger([
        L(10, "TaskAdded", { task: "G1.A", goal: "G1" }),
        L(9, "OwnerItemQueued", { item: "I5", kind: "decision", title: "t", place: "p", minutes: 1 }),
        L(8, "TaskWaiting", { task: "G1.A", on: { item: "I5" } }),
        L(7, "OwnerItemAnswered", { item: "I5" }),
        L(1, "BackendTick", { runs: 0, ready: 0, waiting_owner: 0 }),
      ]);
      assert.ok(codes(check(d)).includes("cleared-wait"));
      must(d, ev, body);
      if (ev === "TaskStarted") must(d, "RunEnded", { task: "G1.A", run: "r1", status: "done" });
      assert.ok(!codes(check(d)).includes("cleared-wait"), ev);
    }
  });

  it("O3 stop everything: CmdHold all -> HoldSet shows under HELD; HoldEnded clears it", () => {
    const d = tmp();
    const cmd = must(d, "CmdHold", { scope: "all", end: ago(-120), now: true }, "lead");
    must(d, "HoldSet", { scope: "all", end: ago(-120), cmd_ts: cmd.ts });
    must(d, "CmdDone", { cmd_ts: cmd.ts });
    const held = ens(d, ["board"]);
    assert.equal(held.code, 0, held.err);
    const sec = sections(held.out);
    assert.ok(sec["HELD"], "board has a HELD section");
    assert.match(sec["HELD"], /all/);
    must(d, "HoldEnded", { scope: "all" });
    const free = sections(ens(d, ["board"]).out);
    assert.ok(!/\ball\b/.test((free["HELD"] ?? "").split("\n").slice(1).join("\n")), "HELD no longer lists the scope");
    assert.ok(JSON.stringify(stateJson(d)).length > 0);
  });

  it("O3 CmdRelease and CmdCancel are accepted from the lead", () => {
    const d = tmp();
    assert.equal(append(d, "CmdRelease", { scope: "all" }, "lead").code, 0);
    assert.equal(append(d, "CmdCancel", { scope: "G1" }, "lead").code, 0);
  });

  it("O4 what's happening: board shows sections in order, the cleared wait first", () => {
    const d = withLedger([
      L(120, "GoalAdded", { goal: "G1" }),
      L(119, "TaskAdded", { task: "G1.A", goal: "G1" }),
      L(118, "TaskAdded", { task: "G1.B", goal: "G1" }),
      L(117, "TaskAdded", { task: "G1.C", goal: "G1" }),
      L(116, "OwnerItemQueued", { item: "I3", kind: "decision", title: "pick the colour", place: "desk", minutes: 2 }),
      L(115, "OwnerItemSent", { item: "I3" }),
      L(114, "OwnerItemQueued", { item: "I4", kind: "manual", title: "other", place: "desk", minutes: 2 }),
      L(113, "TaskWaiting", { task: "G1.A", on: { item: "I4" } }),
      L(112, "OwnerItemAnswered", { item: "I4", choice: "x" }),
      L(111, "TaskWaiting", { task: "G1.C", on: { item: "I3" } }),
      L(30, "TaskStarted", { task: "G1.B", run: "r1", agent: "agent-1", budget_min: 90 }),
      L(20, "HoldSet", { scope: "G9", end: ago(-60) }),
      L(1, "BackendTick", { runs: 1, ready: 0, waiting_owner: 1 }),
    ]);
    const r = ens(d, ["board"]);
    assert.equal(r.code, 0, r.err);
    for (const line of r.out.split("\n")) assert.ok([...line].length <= 160, `line too long: ${line}`);
    const order = sectionOrder(r.out);
    assert.deepEqual(order, ["AS OF", "CHECK", "WAITING ON YOU", "RUNNING", "WAITING", "HELD", "LATE", "TODAY"].filter((s) => order.includes(s)));
    for (const want of ["AS OF", "CHECK", "WAITING ON YOU", "RUNNING", "WAITING"]) assert.ok(order.includes(want), `section ${want}`);
    const sec = sections(r.out);
    assert.match(sec["CHECK"], /cleared-wait/, "cleared wait listed in CHECK");
    assert.match(sec["CHECK"], /G1\.A/);
    assert.ok(r.out.indexOf("cleared-wait") < r.out.indexOf("I3"), "the cleared wait comes before the owner items");
    assert.match(sec["WAITING ON YOU"], /I3/);
    assert.match(sec["RUNNING"], /G1\.B/);
    assert.match(sec["WAITING"], /G1\.C/);
    assert.match(sec["HELD"], /G9/);
  });

  it("O4 a clean ledger prints CHECK clean; many errors show only the first three", () => {
    const clean = ens(withLedger([L(1, "BackendTick", { runs: 0, ready: 0, waiting_owner: 0 })]), ["board"]);
    assert.match(sections(clean.out)["CHECK"], /clean/);
    const lines = [L(100, "GoalAdded", { goal: "G1" })];
    for (let i = 1; i <= 6; i++) lines.push(L(90, "TaskAdded", { task: `G1.T${i}`, goal: "G1" }), L(80, "TaskWaiting", { task: `G1.T${i}`, on: { at: ago(500) } }));
    const r = ens(withLedger(lines), ["board"]);
    const sec = sections(r.out)["CHECK"];
    assert.match(sec, /\d+ errors/, "error count shown");
    assert.equal((sec.match(/cleared-wait/g) ?? []).length, 3, "first three error lines only");
  });

  it("O4 board --write puts the same sections in BOARD.md", () => {
    const d = withLedger([L(5, "GoalAdded", { goal: "G1" })]);
    assert.equal(ens(d, ["board", "--write"]).code, 0);
    const t = fs.readFileSync(path.join(d, "BOARD.md"), "utf8");
    assert.deepEqual(sectionOrder(t), sectionOrder(ens(d, ["board"]).out));
  });

  it("O5 owner pastes output after a manual step: CmdFeedback leaves the item open until answered", () => {
    const d = tmp();
    must(d, "OwnerItemQueued", { item: "I27", kind: "manual", class: "physical", title: "run the thing", place: "desk", minutes: 5 });
    must(d, "OwnerItemSent", { item: "I27" });
    const fb = must(d, "CmdFeedback", { text: "here is the output you asked for", about: "I27" }, "lead");
    let st = statusesOf(stateJson(d), "I27");
    assert.ok(st.has("sent"), `still open after the lead's feedback: ${[...st]}`);
    assert.ok(!st.has("answered"));
    must(d, "OwnerItemAnswered", { item: "I27", answer: "pasted", cmd_ts: fb.ts });
    must(d, "CmdDone", { cmd_ts: fb.ts });
    st = statusesOf(stateJson(d), "I27");
    assert.ok(st.has("answered"));
    assert.ok(!st.has("sent"));
    assert.equal(check(d).code, 0);
  });

  it("O5 CmdFeedback without a backend CmdDone is a pending-cmd after 10 minutes", () => {
    const d = withLedger([LEAD(15, "CmdFeedback", { text: "pasted output", about: "I27" })]);
    assert.ok(codes(check(d)).includes("pending-cmd"));
  });

  it("O5 OwnerItemWithdrawn closes an item too", () => {
    const d = tmp();
    must(d, "OwnerItemQueued", { item: "I9", kind: "secret", class: "secret", title: "t", place: "p", minutes: 1 });
    must(d, "OwnerItemWithdrawn", { item: "I9" });
    assert.ok(statusesOf(stateJson(d), "I9").has("withdrawn"));
  });
});
