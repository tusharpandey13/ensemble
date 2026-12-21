import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import { L, ago, ens, ledgerPath, skip, tmp } from "../helpers.ts";

const add = (d: string, ev: string, data: object, by = "backend") => ens(d, ["append", ev, JSON.stringify(data), "--by", by]);
/** The ts of the last CmdHold line in the ledger. */
const lastCmdTs = (d: string): string => {
  const rows = fs.readFileSync(ledgerPath(d), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)).filter((o) => o.ev === "CmdHold");
  return rows[rows.length - 1].ts;
};
const yearLater = () => new Date(Date.now() + 365 * 86400000).toISOString();
/** Goal G1 with a ready task, held with no end by the owner's words. Returns the CmdHold ts. */
function held(): { d: string; cmdTs: string } {
  const d = tmp("h1");
  assert.equal(add(d, "GoalAdded", { goal: "G1" }).code, 0);
  assert.equal(add(d, "TaskAdded", { task: "G1.A", goal: "G1" }).code, 0);
  const c = add(d, "CmdHold", { scope: "G1", now: true, owner_words: "pause everything" }, "lead");
  assert.equal(c.code, 0, c.err);
  return { d, cmdTs: lastCmdTs(d) };
}

describe("H1 open-ended holds", { skip }, () => {
  it("CmdHold with no end needs owner_words", () => {
    const d = tmp("h1a");
    const bad = add(d, "CmdHold", { scope: "G1", now: true }, "lead");
    assert.equal(bad.code, 2);
    assert.match(bad.err, /end/);
    assert.match(bad.err, /owner_words/);
    assert.equal(add(d, "CmdHold", { scope: "G1", now: true, owner_words: "  " }, "lead").code, 2);
    assert.equal(add(d, "CmdHold", { scope: "G1", now: true, owner_words: "pause" }, "lead").code, 0);
    assert.equal(add(d, "CmdHold", { scope: "G2", now: true, end: "not a time" }, "lead").code, 2);
  });

  it("HoldSet with no end must name an open-ended CmdHold of the same scope", () => {
    const { d, cmdTs } = held();
    assert.ok(cmdTs, "the CmdHold ts is read back");
    assert.equal(add(d, "HoldSet", { scope: "G1" }).code, 2, "no cmd_ts");
    assert.equal(add(d, "HoldSet", { scope: "G1", cmd_ts: "2000-01-01T00:00:00+00:00" }).code, 2, "unknown command");
    assert.equal(add(d, "HoldSet", { scope: "G2", cmd_ts: cmdTs }).code, 2, "other scope");
    assert.equal(add(d, "HoldSet", { scope: "G1", cmd_ts: cmdTs }).code, 0);
  });

  it("HoldSet with no end is refused when the named CmdHold has an end", () => {
    const d = tmp("h1b");
    assert.equal(add(d, "GoalAdded", { goal: "G1" }).code, 0);
    assert.equal(add(d, "CmdHold", { scope: "G1", now: true, end: yearLater(), owner_words: "pause" }, "lead").code, 0);
    const cmdTs = lastCmdTs(d);
    const r = add(d, "HoldSet", { scope: "G1", cmd_ts: cmdTs });
    assert.equal(r.code, 2);
    assert.match(r.err, /no end/);
  });

  it("an open-ended hold still counts a year later and HoldEnded ends it", () => {
    const { d, cmdTs } = held();
    assert.equal(add(d, "HoldSet", { scope: "G1", cmd_ts: cmdTs }).code, 0);
    // ENS_NOW moves the clock of `wakes` only; the other readers use the real clock, where the hold simply must count.
    const chk = ens(d, ["check"]);
    assert.ok(!chk.out.includes("expired-hold"), chk.out);
    assert.ok(!chk.out.includes("stalled-goal"), chk.out);
    const w = JSON.parse(ens(d, ["wakes", "--json"], { env: { ENS_NOW: yearLater() } }).out);
    assert.ok(!w.wakes.some((x: { kind: string }) => x.kind === "deadline"), "no deadline wake a year later");
    assert.equal(w.next_deadline, null);
    assert.deepEqual(JSON.parse(ens(d, ["rank", "--json"]).out).held, ["G1"]);
    assert.equal(ens(d, ["next-deadline"]).out.trim(), "none");
    assert.match(ens(d, ["board"]).out, /G1 · held until released/);
    assert.equal(add(d, "HoldEnded", { scope: "G1" }).code, 0);
    assert.ok(!ens(d, ["board"]).out.includes("held until released"));
  });

  it("a hold with an end still expires", () => {
    const d = tmp("h1c");
    assert.equal(add(d, "GoalAdded", { goal: "G1" }).code, 0);
    assert.equal(add(d, "HoldSet", { scope: "G1", end: new Date(Date.now() + 3600000).toISOString() }).code, 0);
    assert.ok(JSON.parse(ens(d, ["wakes", "--json"], { env: { ENS_NOW: yearLater() } }).out).wakes.some((x: { kind: string }) => x.kind === "deadline"));
    const e = tmp("h1d");
    fs.writeFileSync(ledgerPath(e), [L(120, "GoalAdded", { goal: "G1" }), L(90, "HoldSet", { scope: "G1", end: ago(30) })].join("\n") + "\n");
    assert.match(ens(e, ["check"]).out, /expired-hold/);
  });
});
