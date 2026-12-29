// `checks_off` in ens.config.json: named checks are skipped by `ens check` and the board.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { check, codes, ens, must, skip, tmp } from "../helpers.ts";

/** A ready task with no run: idle-with-work fires. */
function idle(): string {
  const d = tmp("off");
  must(d, "GoalAdded", { goal: "G1" });
  must(d, "TaskAdded", { task: "G1.A", goal: "G1" });
  must(d, "TaskReady", { task: "G1.A" });
  return d;
}
const config = (d: string, o: object) => fs.writeFileSync(path.join(d, "ens.config.json"), JSON.stringify(o));

describe("checks_off", { skip }, () => {
  it("on (not listed): the check reports", () => {
    const d = idle();
    assert.ok(codes(check(d)).includes("idle-with-work"));
    config(d, { checks_off: ["stalled-goal"] });
    assert.ok(codes(check(d)).includes("idle-with-work"));
  });

  it("off: the named check is skipped by check and by the board", () => {
    const d = idle();
    config(d, { checks_off: ["idle-with-work", "stalled-goal"] });
    const r = check(d);
    assert.equal(r.code, 0, r.out);
    assert.ok(!codes(r).includes("idle-with-work"));
    const b = ens(d, ["board"]);
    assert.doesNotMatch(b.out, /idle-with-work/);
  });

  it("unknown name: an error naming the entry, fail closed", () => {
    const d = idle();
    config(d, { checks_off: ["idle-with-work", "no-such-check"] });
    const r = check(d);
    assert.notEqual(r.code, 0);
    assert.match(r.err, /checks_off.*"no-such-check"/);
  });

  it("a retired name (judge-due) is accepted with one warning naming it as retired", () => {
    const d = idle();
    config(d, { checks_off: ["judge-due", "stalled-goal"] });
    const r = check(d);
    assert.ok(codes(r).includes("idle-with-work"), r.out);
    const w = r.err.split("\n").filter((l) => /judge-due/.test(l));
    assert.equal(w.length, 1, r.err);
    assert.match(w[0], /^ens: warning: .*judge-due.*retired/);
  });

  it("an integrity check cannot be switched off: an error naming it, fail closed", () => {
    for (const name of ["ledger-tampered", "bypass", "time-backwards", "bad-line", "check-failed", "owner-tap"]) {
      const d = idle();
      config(d, { checks_off: ["idle-with-work", name] });
      const r = check(d);
      assert.notEqual(r.code, 0, name);
      assert.match(r.err, new RegExp(`checks_off cannot name ${name}`));
    }
  });

  it("not an array of strings: an error", () => {
    const d = idle();
    config(d, { checks_off: "idle-with-work" });
    const r = check(d);
    assert.notEqual(r.code, 0);
    assert.match(r.err, /checks_off must be an array/);
  });
});
