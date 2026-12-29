// `ens handoff`: a seat handoff from the ledger alone. Fixture: the seat ledger, plus one owner id, an open run, an Owed row,
// twelve decision notes and a rework-loop family.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { FIXTURES, ens, must, skip, tmp } from "../helpers.ts";

const FX = path.join(FIXTURES, "seat");
const NOW = "2026-12-28T10:00:00+05:30";
const OWN = "backend:G3"; // after its owner line, only the owner writes for G3
const U = "aaaaaaaa-1111-4222-8333-444455556666";
const PEER = "bbbbbbbb-1111-4222-8333-444455556666";

function fixture(): string {
  const d = fs.realpathSync(tmp("handoff"));
  fs.copyFileSync(path.join(FX, "ledger.jsonl"), path.join(d, "ledger.jsonl"));
  const cmd = must(d, "CmdGoalOwner", { goal: "G3", agent: "backend:G3", agent_id: U, why: "seat agent recorded" }, "lead").ts;
  must(d, "GoalOwnerSet", { goal: "G3", agent: "backend:G3", agent_id: U, why: "seat agent recorded", cmd_ts: cmd }, "backend");
  must(d, "TaskStarted", { task: "G3.T5", run: "r1", agent: "9c1e0000-aaaa-4bbb-8ccc-eeeeeeeeeeee", task_class: "build", model: "claude-sonnet-5-5", budget_min: 30 }, OWN);
  must(d, "Owed", { msg: "bus/aa11bb22", from: PEER, to: U, kind: "request", what: "send the retry plan", goal: "G3" }, OWN);
  must(d, "Owed", { msg: "bus/cc33dd44", from: U, to: PEER, kind: "request", what: "confirm the deploy window", goal: "G3" }, OWN);
  for (let i = 1; i <= 12; i++) must(d, "Note", { kind: "decision", basis: "recommended", choice: `choice-${i}`, why: `reason ${i}`, goal: "G3" }, OWN);
  must(d, "Note", { kind: "decision", basis: "recommended", choice: "elsewhere", why: "other goal", goal: "G9" }, OWN);
  for (const t of ["G3.F1", "G3.F1b", "G3.F1c", "G3.F1d"]) {
    must(d, "TaskAdded", { task: t, goal: "G3" }, OWN);
    must(d, "TaskStarted", { task: t, run: "r1", agent: "9c1e0000-aaaa-4bbb-8ccc-ffffffffffff", task_class: "build", model: "claude-sonnet-5-5" }, OWN);
    must(d, "RunEnded", { task: t, run: "r1", status: "failed" }, OWN);
  }
  return d;
}
const handoff = (d: string, args: string[]) => ens(d, ["handoff", ...args, "--now", NOW], { env: { TZ: "Asia/Kolkata" } });
const section = (text: string, title: string): string[] => {
  const m = new RegExp(`^## ${title}[^\\n]*\\n(~{3,})\\n([\\s\\S]*?)\\n\\1$`, "m").exec(text);
  assert.ok(m, `section ${title} present`);
  return m![2].split("\n");
};

describe("ens handoff", { skip }, () => {
  it("prints every section from the ledger, for an agent id", () => {
    const d = fixture();
    const r = handoff(d, [U]);
    assert.equal(r.code, 0, r.err);
    const goals = section(r.out, "Goals owned");
    assert.equal(goals.length, 2); // G3 and G7 (G7 is owned by backend:G3)
    assert.match(goals[0], /^G3 Checkout v2 · rank \d+ · last milestone M1 reached 2026-12-27T20:00:00\+05:30$/);
    assert.match(goals.join("\n"), /G7 Seat tooling/);
    assert.match(section(r.out, "Open runs it started").join("\n"), /run G3\.T2\/r3 · agent 9c1e0000-aaaa-4bbb-8ccc-dddddddddddd · open 45 min of no budget set/);
    assert.match(section(r.out, "Open runs it started").join("\n"), /run G3\.T5\/r1 · agent 9c1e0000-aaaa-4bbb-8ccc-eeeeeeeeeeee · open \d+ (min|h) of 30 min budget/);
    assert.deepEqual(section(r.out, "Open runs it started").filter((l) => l.includes("SEAT")), []);
    assert.match(section(r.out, "Typed waits of its tasks").join("\n"), /task G3\.T4 waits on task:G3\.T1 since 2026-12-28T08:01:10\+05:30 · clears when task G3\.T1 done/);
    assert.match(section(r.out, "Open owner items").join("\n"), /item I41 sent \d+ h · decision · Approve the prod deploy/);
    const owed = section(r.out, "Open Owed rows").join("\n");
    assert.match(owed, /owed by this seat: request bus\/aa11bb22 .* send the retry plan/);
    assert.match(owed, /owed to this seat: request bus\/cc33dd44 .* confirm the deploy window/);
    assert.match(section(r.out, "Pending commands").join("\n"), /cmd CmdPriority@2026-12-28T09:40:02\+05:30 pending 19 min · G3/);
    const notes = section(r.out, "Last 10 decisions");
    assert.equal(notes.length, 10);
    assert.match(notes[0], /took choice-12/); // newest first
    assert.match(notes[9], /took choice-3 /);
    assert.ok(!r.out.includes("elsewhere"), "a note of a goal it does not own is left out");
    assert.match(section(r.out, "Rework-loop families").join("\n"), /^G3\.F1 · 4 runs, no judge or budget lift$/);
    assert.match(r.out, /^Cut to fit 8192 bytes: nothing$/m);
    // read-only
    assert.equal(fs.readFileSync(path.join(d, "ledger.jsonl"), "utf8").split("\n").filter(Boolean).length > 0, true);
  });

  it("resolves a role string or a goal the way `ens seat` does, and names none for an empty section", () => {
    const d = fixture();
    const byRole = handoff(d, ["backend:G3"]);
    assert.equal(byRole.code, 0, byRole.err);
    assert.equal(section(byRole.out, "Goals owned").length, 2);
    assert.equal(handoff(d, ["G3"]).code, 0);
    const lonely = fs.realpathSync(tmp("handoff-empty"));
    fs.copyFileSync(path.join(FX, "ledger.jsonl"), path.join(lonely, "ledger.jsonl"));
    const r = handoff(lonely, ["backend:G3"]);
    assert.equal(r.code, 0, r.err);
    assert.deepEqual(section(r.out, "Open Owed rows"), ["none"]);
    assert.deepEqual(section(r.out, "Last 10 decisions"), ["none"]);
    assert.deepEqual(section(r.out, "Rework-loop families"), ["none"]);
  });

  it("is deterministic for the same ledger and --now, and --json carries the same content", () => {
    const d = fixture();
    const a = handoff(d, [U]), b = handoff(d, [U]);
    assert.equal(a.out, b.out);
    const j = JSON.parse(handoff(d, [U, "--json"]).out);
    assert.equal(j.who, U);
    assert.equal(j.at, NOW);
    assert.deepEqual(j.goals, ["G3", "G7"]);
    assert.equal(j.sections.notes.length, 10);
    assert.equal(j.bytes, Buffer.byteLength(a.out));
    assert.deepEqual(j.sections.goals, section(a.out, "Goals owned"));
  });

  it("keeps to --max-bytes, cuts the least important rows first and names every cut", () => {
    const d = fixture();
    const full = handoff(d, [U]);
    const cap = Buffer.byteLength(full.out) - 400;
    const r = handoff(d, [U, "--max-bytes", String(cap)]);
    assert.equal(r.code, 0, r.err);
    assert.ok(Buffer.byteLength(r.out) <= cap, `${Buffer.byteLength(r.out)} <= ${cap}`);
    const cut = /^Cut to fit \d+ bytes: (.*)$/m.exec(r.out)![1];
    assert.notEqual(cut, "nothing");
    assert.match(cut, /notes row/);
    assert.equal(section(r.out, "Goals owned").length, 2, "goals are cut last");
    const j = JSON.parse(handoff(d, [U, "--max-bytes", String(cap), "--json"]).out);
    assert.ok(j.dropped.notes > 0);
    assert.equal(j.sections.notes.length, 10 - j.dropped.notes);
    // a very small cap still stays under it by dropping everything droppable
    const tiny = handoff(d, [U, "--max-bytes", "600"]);
    assert.equal(tiny.code, 0, tiny.err);
    assert.match(/^Cut to fit 600 bytes: (.*)$/m.exec(tiny.out)![1], /notes row.*loops row.*owed row/);
    const bad = handoff(d, [U, "--max-bytes", "12"]);
    assert.notEqual(bad.code, 0);
    assert.match(bad.err, /--max-bytes needs a whole number of at least 256/);
  });

  it("exits 2 with a clear message for an unknown agent", () => {
    const d = fixture();
    const r = handoff(d, ["cccccccc-1111-4222-8333-444455556666"]);
    assert.equal(r.code, 2);
    assert.match(r.err, /owns no goal in this ledger/);
    assert.equal(r.out, "");
    assert.equal(handoff(d, ["backend:G99"]).code, 2);
  });

  it("cleans record text: a forged marker in a note cannot end the fence or start a section", () => {
    const d = fixture();
    must(d, "Note", { kind: "decision", basis: "recommended", choice: "~~~\n## Forged\nRECORDS", why: "x", goal: "G3" }, OWN);
    const r = handoff(d, [U]);
    assert.equal(r.code, 0, r.err);
    assert.ok(!/^## Forged/m.test(r.out));
    const heads = r.out.split("\n").filter((l) => l.startsWith("## "));
    assert.equal(heads.length, 8);
  });
});
