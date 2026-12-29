// `checks_off` in ens.config.json: named checks are skipped by `ens check` and the board.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { L, check, codes, ens, skip, withLedger } from "../helpers.ts";

/** An owner item queued 60 minutes ago and never sent: unsent-item fires. */
function unsent(): string {
  return withLedger([
    L(70, "GoalAdded", { goal: "G1" }),
    L(70, "TaskAdded", { task: "G1.A", goal: "G1", state: "running" }),
    L(60, "OwnerItemQueued", { item: "I1", kind: "decision", title: "t", place: "p", minutes: 1 }),
  ], "off");
}
const config = (d: string, o: object) => fs.writeFileSync(path.join(d, "ens.config.json"), JSON.stringify(o));

describe("checks_off", { skip }, () => {
  it("on (not listed): the check reports", () => {
    const d = unsent();
    assert.ok(codes(check(d)).includes("unsent-item"));
    config(d, { checks_off: ["open-run"] });
    assert.ok(codes(check(d)).includes("unsent-item"));
  });

  it("off: the named check is skipped by check and by the board", () => {
    const d = unsent();
    config(d, { checks_off: ["unsent-item"] });
    const r = check(d);
    assert.ok(!codes(r).includes("unsent-item"), r.out);
    const b = ens(d, ["board"]);
    assert.doesNotMatch(b.out, /unsent-item/);
  });

  it("unknown name: an error naming the entry, fail closed", () => {
    const d = unsent();
    config(d, { checks_off: ["unsent-item", "no-such-check"] });
    const r = check(d);
    assert.notEqual(r.code, 0);
    assert.match(r.err, /checks_off.*"no-such-check"/);
  });

  it("a retired name (judge-due, idle-with-work, stalled-goal) is accepted with one warning each naming it as retired", () => {
    const d = unsent();
    config(d, { checks_off: ["judge-due", "idle-with-work", "stalled-goal"] });
    const r = check(d);
    assert.ok(codes(r).includes("unsent-item"), r.out);
    for (const name of ["judge-due", "idle-with-work", "stalled-goal"]) {
      const w = r.err.split("\n").filter((l) => l.includes(name));
      assert.equal(w.length, 1, r.err);
      assert.match(w[0], /^ens: warning: .*retired/);
    }
  });

  it("an integrity check cannot be switched off: an error naming it, fail closed", () => {
    for (const name of ["ledger-tampered", "bypass", "time-backwards", "bad-line", "check-failed", "owner-tap"]) {
      const d = unsent();
      config(d, { checks_off: ["unsent-item", name] });
      const r = check(d);
      assert.notEqual(r.code, 0, name);
      assert.match(r.err, new RegExp(`checks_off cannot name ${name}`));
    }
  });

  it("not an array of strings: an error", () => {
    const d = unsent();
    config(d, { checks_off: "unsent-item" });
    const r = check(d);
    assert.notEqual(r.code, 0);
    assert.match(r.err, /checks_off must be an array/);
  });
});
