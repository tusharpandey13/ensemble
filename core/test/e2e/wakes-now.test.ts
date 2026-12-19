import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { ago, ens, skip, tmp } from "../helpers.ts";

const L = (min: number, ev: string, d: object, by = "backend") => JSON.stringify({ ts: ago(min), by, ev, d, v: 1 });
/** G1.A waits on a time 30 minutes ago: open now, not yet open 45 minutes ago. */
function ledger(): { d: string; at: string } {
  const d = tmp("wknow");
  const at = ago(30);
  fs.writeFileSync(path.join(d, "ledger.jsonl"), [L(90, "GoalAdded", { goal: "G1" }), L(89, "TaskAdded", { task: "G1.A", goal: "G1" }), L(60, "TaskWaiting", { task: "G1.A", on: { at } })].join("\n") + "\n");
  return { d, at };
}
const run = (d: string, args: string[], env?: Record<string, string>) => ens(d, ["wakes", "--json", ...args], env ? { env } : undefined);

describe("ens wakes --now", { skip }, () => {
  it("--now moves the clock: before the wait's time there is no reason and the deadline is that time", () => {
    const { d, at } = ledger();
    assert.equal(JSON.parse(run(d, []).out).wakes.length, 1);
    const early = JSON.parse(run(d, ["--now", ago(45)]).out);
    assert.equal(early.wakes.length, 0);
    assert.equal(Date.parse(early.next_deadline), Date.parse(at));
    const late = JSON.parse(run(d, ["--now", ago(-10)]).out);
    assert.equal(late.wakes.length, 1);
    assert.equal(late.next_deadline, null);
  });

  it("accepts epoch seconds and an ISO time with offset, and reports the time it used", () => {
    const { d } = ledger();
    const sec = Math.floor(Date.now() / 1000) - 45 * 60;
    const a = JSON.parse(run(d, ["--now", String(sec)]).out);
    const b = JSON.parse(run(d, ["--now", new Date(sec * 1000).toISOString()]).out);
    assert.equal(a.wakes.length, 0);
    assert.equal(Date.parse(a.now), sec * 1000);
    assert.equal(Date.parse(b.now), sec * 1000);
  });

  it("ENS_NOW works the same, and the flag wins over it", () => {
    const { d } = ledger();
    const sec = String(Math.floor(Date.parse(ago(45)) / 1000));
    assert.equal(JSON.parse(run(d, [], { ENS_NOW: sec }).out).wakes.length, 0);
    assert.equal(JSON.parse(run(d, ["--now", ago(-10)], { ENS_NOW: sec }).out).wakes.length, 1);
  });

  it("a bad value is exit 2, from the flag and from ENS_NOW", () => {
    const { d } = ledger();
    for (const bad of ["banana", "2026-12-18", "2026-12-18T10:00:00", "1e9", "-5"]) {
      const r = run(d, ["--now", bad]);
      assert.equal(r.code, 2, `${bad}: ${r.err}`);
      assert.match(r.err, /--now takes epoch seconds or an ISO time with offset/);
    }
    const e = run(d, [], { ENS_NOW: "banana" });
    assert.equal(e.code, 2);
    assert.match(e.err, /ENS_NOW takes/);
    assert.equal(run(d, ["--now"]).code, 2);
  });
});
