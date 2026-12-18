// G1v: `ens verify` skips the full pass when the ledger's size and mtime match the anchor, except on a forced minute, with --full, or when they differ.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import { ens, ledgerPath, must, skip, tmp } from "../helpers.ts";

const NON_FORCED = String(60 * 7); // minute 7 of the hour: floor(t/60) % 10 == 7
const FORCED = String(60 * 20); // minute 20: % 10 == 0
const at = (sec: string) => ({ env: { ENS_NOW: sec } });
const run = (d: string, sec: string, ...more: string[]) => ens(d, ["verify", "--json", ...more], at(sec));
const alarmPath = (d: string) => `${d}/LEDGER-ALARM.log`;

function fresh(n = 5): string {
  const d = tmp("g1v");
  assert.equal(ens(d, ["init"]).code, 0);
  for (let i = 1; i <= n; i++) must(d, "GoalAdded", { goal: `G${i}` });
  return d;
}

describe("g1v verify stat shortcut", { skip }, () => {
  it("unchanged file, non-forced minute: mode stat, nothing read", () => {
    const d = fresh();
    const r = run(d, NON_FORCED);
    assert.equal(r.code, 0, r.err);
    const j = JSON.parse(r.out);
    assert.deepEqual([j.status, j.mode, j.bytes_read, j.forced, j.lines], ["ok", "stat", 0, false, 5]);
  });

  it("unchanged file, forced minute: full pass", () => {
    const d = fresh();
    const j = JSON.parse(run(d, FORCED).out);
    assert.deepEqual([j.status, j.mode, j.forced], ["ok", "full", true]);
    assert.ok(j.bytes_read > 0);
  });

  it("--full forces the pass on any minute; --full-every moves the period", () => {
    const d = fresh();
    const a = JSON.parse(run(d, NON_FORCED, "--full").out);
    assert.deepEqual([a.mode, a.forced], ["full", false]);
    const b = JSON.parse(run(d, NON_FORCED, "--full-every", "7").out); // minute 7 % 7 == 0
    assert.deepEqual([b.mode, b.forced], ["full", true]);
    const c = JSON.parse(run(d, FORCED, "--full-every", "7").out); // minute 20 % 7 != 0
    assert.deepEqual([c.mode, c.forced], ["stat", false]);
    for (const bad of ["0", "x", "1.5"]) assert.equal(ens(d, ["verify", "--full-every", bad]).code, 2, bad);
  });

  it("a deleted, edited or truncated ledger is caught on a non-forced minute because size or mtime changed", () => {
    for (const how of ["delete", "edit", "truncate"]) {
      const d = fresh();
      const ls = fs.readFileSync(ledgerPath(d), "utf8").split("\n").filter(Boolean);
      if (how === "delete") fs.writeFileSync(ledgerPath(d), [ls[0], ls[1], ls[3], ls[4]].join("\n") + "\n");
      if (how === "edit") { fs.writeFileSync(ledgerPath(d), fs.readFileSync(ledgerPath(d), "utf8").replace("G2", "Gx")); fs.utimesSync(ledgerPath(d), new Date(), new Date(Date.now() + 5000)); }
      if (how === "truncate") fs.truncateSync(ledgerPath(d), 40);
      const r = run(d, NON_FORCED);
      assert.equal(r.code, 4, how + r.out + r.err);
      assert.equal(JSON.parse(r.out).mode, "full");
    }
  });

  it("a same-size rewrite with the mtime restored passes the stat path, and is caught on a forced minute and by --full", () => {
    const d = fresh();
    const st = fs.statSync(ledgerPath(d));
    fs.writeFileSync(ledgerPath(d), fs.readFileSync(ledgerPath(d), "utf8").replace("G2", "Gx"));
    fs.utimesSync(ledgerPath(d), st.atime, st.mtime);
    const same = fs.statSync(ledgerPath(d));
    // utimes sets mtime to the nearest representable value; make the anchor agree so the test is about the shortcut, not the clock's rounding
    const ap = `${d}/.ledger-anchor`;
    const a = JSON.parse(fs.readFileSync(ap, "utf8"));
    if (a.mtime_ms !== same.mtimeMs) fs.writeFileSync(ap, JSON.stringify({ ...a, mtime_ms: same.mtimeMs }) + "\n");
    const quick = run(d, NON_FORCED);
    assert.equal(quick.code, 0, "the stat shortcut cannot see it");
    assert.equal(JSON.parse(quick.out).mode, "stat");
    assert.equal(run(d, NON_FORCED, "--full").code, 4);
    assert.equal(fs.readFileSync(alarmPath(d), "utf8").split("\n").filter(Boolean).length, 1);
    const forced = run(d, FORCED);
    assert.equal(forced.code, 4);
    assert.equal(fs.readFileSync(alarmPath(d), "utf8").split("\n").filter(Boolean).length, 1, "edge-triggered: one alarm for the same break");
  });

  it("no anchor yet is unchanged; a bad ENS_NOW falls back to the real clock", () => {
    const d = tmp("g1v-noanchor");
    fs.writeFileSync(ledgerPath(d), "");
    const r = ens(d, ["verify"], { env: { ENS_NOW: "banana" } });
    assert.equal(r.code, 0, r.err);
    assert.match(r.out, /no anchor yet/);
  });
});
