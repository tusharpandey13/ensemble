// P1f through the CLI: the per-ledger prioritizer setting, a live-shaped ledger with no config, the header and the exit code.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { pathToFileURL } from "node:url";
import { append, ens, readLedger, skip, tmp, writeLedger, L, LEAD } from "../helpers.ts";

const q = { item: "I1", kind: "identity", title: "login", place: "the phone", minutes: 2 };
const setting = (d: string, v: unknown) => fs.writeFileSync(path.join(d, "ens.config.json"), JSON.stringify({ prioritizer: v }));
const rate = (min: number, g: string, r: number) => [LEAD(min, "CmdPriority", { goal: g, rate: r, why: "w" }), L(min - 0.01, "PrioritySet", { goal: g, rate: r, why: "w", cmd_ts: "x" })];

describe("p1f the prioritizer setting", { skip }, () => {
  it("a live-shaped ledger with no config: the old item shapes are written with a warning, and check never gets a new exit code", () => {
    const d = tmp();
    // the live backend's shape: a decision item, no class, an id used twice
    const a = append(d, "OwnerItemQueued", { ...q, kind: "decision" });
    assert.equal(a.code, 0, a.err);
    assert.match(a.err, /warning: d\.kind/);
    const b = append(d, "OwnerItemQueued", { ...q, item: "I2" });
    assert.equal(b.code, 0, b.err);
    assert.match(b.err, /warning/);
    const c = append(d, "OwnerItemQueued", q);
    assert.equal(c.code, 2, "a reused item id is refused whatever the prioritizer mode");
    assert.match(c.err, /already in the ledger/);
    assert.equal(readLedger(d).length, 2, "the reused id was not written");
    const before = ens(d, ["check"]);
    // adopting every prioritizer field does not turn check red: alarms are listed apart and the exit code counts errors only
    writeLedger(d, [...readLedger(d), L(1560, "GoalAdded", { goal: "G1", text: "a", kind: "owner" }), ...rate(1559, "G1", 5), L(1558, "TaskAdded", { task: "G1.T1", goal: "G1" }), L(1557, "TaskWaiting", { task: "G1.T1", on: { at: "2999-01-01T00:00:00+00:00" } })]);
    const after = ens(d, ["check"]);
    assert.match(after.out, /^alarm no-outcome G1/m);
    const errs = (o: string) => o.split("\n").filter((l) => l.startsWith("error ") && !/ G1| pending-cmd/.test(l)).join("\n");
    assert.equal(errs(after.out), errs(before.out), "no new error beyond what the new goal itself brings");
    assert.doesNotMatch(after.out, /^error .*(no-outcome|owner-tap|top-share|owner-order|lowered)/m);
  });
  it("enforce rejects what warn only reports; off applies none of the rules", () => {
    const d = tmp();
    setting(d, "enforce");
    assert.equal(append(d, "OwnerItemQueued", q).code, 2);
    assert.equal(append(d, "OwnerItemQueued", { ...q, class: "identity", check: "c" }).code, 0);
    assert.equal(append(d, "OwnerItemQueued", { ...q, class: "identity", check: "c" }).code, 2, "the id is used");
    const off = tmp();
    setting(off, "off");
    const r = append(off, "OwnerItemQueued", { ...q, kind: "decision" });
    assert.equal(r.code, 0, r.err);
    assert.ok(!/warning/.test(r.err), "no warning in off");
  });
  it("off prints no alarm; an unknown setting is a config error", () => {
    const d = tmp();
    setting(d, "off");
    writeLedger(d, [L(1560, "GoalAdded", { goal: "G1", text: "a" }), ...rate(1559, "G1", 5), L(1558, "TaskAdded", { task: "G1.T1", goal: "G1" }), L(1557, "TaskWaiting", { task: "G1.T1", on: { at: "2999-01-01T00:00:00+00:00" } })]);
    assert.doesNotMatch(ens(d, ["check"]).out, /no-outcome/);
    assert.equal(ens(d, ["next-deadline"]).out.trim(), "none");
    setting(d, "loud");
    const bad = ens(d, ["rank"]);
    assert.equal(bad.code, 3);
    assert.match(bad.err, /prioritizer/);
  });
  it("the turn header does not wait on a dead sub-ledger", () => {
    const top = tmp("top");
    const dead = tmp("dead");
    fs.writeFileSync(path.join(top, "ens.config.json"), JSON.stringify({ roots: [dead] }));
    writeLedger(top, [L(100, "GoalAdded", { goal: "G1", kind: "program", ledger: fs.realpathSync(dead), text: "p" })]);
    // Not a time budget: process startup alone can take longer than the 1 s retry sleep on a loaded machine.
    // Instead the CLI's only sleep primitive, Atomics.wait, is recorded by a preloaded module.
    const log = path.join(top, "waits.log");
    const probe = path.join(top, "probe.mjs");
    fs.writeFileSync(probe, [
      `import { appendFileSync } from "node:fs";`,
      `const note = (s) => appendFileSync(${JSON.stringify(log)}, s + "\\n");`,
      `const wait = Atomics.wait;`,
      `Atomics.wait = (a, i, v, ms) => { note("wait " + ms); return wait(a, i, v, ms); };`,
      `note("loaded");`,
    ].join("\n"));
    const env = { NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ""} --import=${pathToFileURL(probe).href}` };
    const f = ens(top, ["focus", "--agent", "leader"], { env });
    assert.equal(f.code, 0, f.err);
    assert.match(f.out, /UNREADABLE/);
    assert.equal(fs.readFileSync(log, "utf8"), "loaded\n", "the header reads once and never sleeps");
  });
  it("check --since: a wake is due only after the given previous check", () => {
    const d = tmp();
    writeLedger(d, [L(1560, "GoalAdded", { goal: "G1", text: "a" }), ...rate(1559, "G1", 5), L(1558, "TaskAdded", { task: "G1.T1", goal: "G1" }), L(1557, "TaskWaiting", { task: "G1.T1", on: { at: "2999-01-01T00:00:00+00:00" } })]);
    assert.doesNotMatch(ens(d, ["check"]).out, /wake due/);
    const bad = ens(d, ["check", "--since", "yesterday"]);
    assert.equal(bad.code, 2);
    const since = new Date(Date.now() - 36 * 3_600_000).toISOString().replace(/\.\d+Z$/, "+00:00");
    assert.match(ens(d, ["check", "--since", since]).out, /wake due/);
  });
});
