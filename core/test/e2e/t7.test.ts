import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { append, check, codes, ens, must, skip, tmp } from "../helpers.ts";

const SHA1 = "a".repeat(64);

describe("T7 fixes", { skip }, () => {
  it("F6: a FIFO at the pins path is an error naming the path, never a hang", () => {
    const d = tmp();
    const prog = tmp("prog");
    const pins = path.join(prog, "PINS.md");
    const mk = spawnSync("mkfifo", [pins]);
    assert.equal(mk.status, 0);
    fs.writeFileSync(path.join(d, "ens.config.json"), JSON.stringify({ pins, roots: [prog] }));
    must(d, "GoalAdded", { goal: "G1" });
    must(d, "TaskAdded", { task: "G1.A", goal: "G1" });
    must(d, "TaskWaiting", { task: "G1.A", on: { pin: "StepOne" } });
    const r = ens(d, ["check"]);
    assert.notEqual(r.signal, "SIGTERM");
    assert.equal(r.code, 1);
    assert.match(r.out, /error check-failed pin-wait .*PINS\.md/);
    assert.ok(r.ms < 20000);
  });

  it("F7: a file wait works through a symlinked root, spelled either way; a link out is still refused", () => {
    const d = tmp();
    const base = tmp("base");
    const real = path.join(base, "real");
    const link = path.join(base, "link");
    fs.mkdirSync(real);
    fs.symlinkSync(real, link);
    fs.symlinkSync("/etc", path.join(real, "esc"));
    fs.writeFileSync(path.join(d, "ens.config.json"), JSON.stringify({ roots: [link] }));
    must(d, "GoalAdded", { goal: "G1" });
    must(d, "TaskAdded", { task: "G1.A", goal: "G1" });
    assert.equal(append(d, "TaskWaiting", { task: "G1.A", on: { file: path.join(link, "f.txt") } }).code, 0);
    assert.equal(append(d, "TaskWaiting", { task: "G1.A", on: { file: path.join(real, "f.txt") } }).code, 0);
    assert.equal(append(d, "TaskWaiting", { task: "G1.A", on: { file: path.join(link, "esc", "hostname") } }).code, 2);
    assert.equal(append(d, "TaskWaiting", { task: "G1.A", on: { file: path.join(real, "dangling", "x") } }).code, 0);
  });

  it("F2: the CLI refuses an answer made for the owner, and a CmdSet without owner_words", () => {
    const d = tmp();
    must(d, "OwnerItemQueued", { item: "I1", kind: "manual", class: "physical", title: "t", place: "p", minutes: 1 });
    assert.equal(append(d, "OwnerItemAnswered", { item: "I1", choice: "you-decide", decided: "A" }).code, 2);
    assert.equal(append(d, "OwnerItemAnswered", { item: "I1", choice: "A" }).code, 2);
    assert.equal(append(d, "OwnerItemAnswered", { item: "I1", choice: "A", cmd_ts: "2026-12-18T10:00:00+05:30" }).code, 2);
    assert.equal(append(d, "CmdSet", { key: "answer", value: { item: "I1", choice: "A" } }, "lead").code, 2);
    const ans = must(d, "CmdAnswer", { item: "I1", choice: "A", owner_words: "A" }, "lead");
    assert.equal(append(d, "OwnerItemAnswered", { item: "I1", choice: "A", cmd_ts: ans.ts }).code, 0);
  });

  it("F3: a queued item with a waiting task is quiet at 0 min", () => {
    const d = tmp();
    must(d, "GoalAdded", { goal: "G1" });
    must(d, "TaskAdded", { task: "G1.A", goal: "G1" });
    must(d, "OwnerItemQueued", { item: "I1", kind: "manual", class: "physical", title: "t", place: "p", minutes: 1 });
    must(d, "TaskWaiting", { task: "G1.A", on: { item: "I1" } });
    assert.ok(!codes(check(d)).includes("idle-with-work"));
  });
});
