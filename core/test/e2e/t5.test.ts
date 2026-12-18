import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { append, check, codes, ens, must, skip, tmp } from "../helpers.ts";

const SHA1 = "a".repeat(64);
const SHA2 = "b".repeat(64);

describe("T5 contract", { skip }, () => {
  it("pin waits need the config; file waits outside ENS_DIR need a root", () => {
    const d = tmp();
    const prog = tmp("prog");
    const pins = path.join(prog, "PINS.md");
    fs.writeFileSync(pins, `| Step | Run | Hash |\n|---|---|---|\n| StepOne | R1 | \`${SHA1}\` |\n`);
    must(d, "GoalAdded", { goal: "G1" });
    must(d, "TaskAdded", { task: "G1.A", goal: "G1" });
    let r = append(d, "TaskWaiting", { task: "G1.A", on: { pin: "StepOne" } });
    assert.equal(r.code, 2);
    assert.match(r.err, /ens\.config\.json/);
    r = append(d, "TaskWaiting", { task: "G1.A", on: { file: pins } });
    assert.equal(r.code, 2);
    fs.writeFileSync(path.join(d, "ens.config.json"), JSON.stringify({ pins, roots: [prog] }));
    assert.equal(append(d, "TaskWaiting", { task: "G1.A", on: { file: path.join(prog, "other.md") } }).code, 0);
    assert.equal(append(d, "TaskWaiting", { task: "G1.A", on: { file: "/etc/hostname" } }).code, 2);
    // a symlink inside the root pointing outside it is refused
    fs.symlinkSync("/etc", path.join(prog, "esc"));
    assert.equal(append(d, "TaskWaiting", { task: "G1.A", on: { file: path.join(prog, "esc", "hostname") } }).code, 2);
    // pin waits: was = current hash does not clear; a changed row does
    assert.equal(append(d, "TaskWaiting", { task: "G1.A", on: { pin: "StepOne", was: SHA1 } }).code, 0);
    assert.ok(!codes(check(d)).includes("cleared-wait"));
    fs.writeFileSync(pins, `| StepOne | R2 | ${SHA2} |\n`);
    assert.ok(codes(check(d)).includes("cleared-wait"));
  });

  it("config with unknown keys or a relative path is an error", () => {
    const d = tmp();
    must(d, "GoalAdded", { goal: "G1" });
    fs.writeFileSync(path.join(d, "ens.config.json"), JSON.stringify({ pins: "rel.md" }));
    const r = append(d, "TaskWaiting", { task: "G1.A", on: { pin: "StepOne" } });
    assert.equal(r.code, 3);
    assert.match(r.err, /absolute/);
  });

  it("unlinked owner waits and string waits are rejected", () => {
    const d = tmp();
    assert.equal(append(d, "TaskWaiting", { task: "G1.A", on: "free text" }).code, 2);
    assert.equal(append(d, "TaskWaiting", { task: "G1.A", on: { owner: "x" } }).code, 2);
    assert.equal(append(d, "TaskWaiting", { task: "G1.A", on: [{ owner: "x" }, { item: "I1" }] }).code, 0);
  });

  it("RuleAdopted rests on a CmdRule; a decision rests on a RuleAdopted; a lead cannot decide", () => {
    const d = tmp();
    assert.equal(append(d, "RuleAdopted", { quoted: "x", cmd_ts: "2026-12-18T10:00:00+05:30" }).code, 2);
    const rule = must(d, "CmdRule", { quoted: "decide the reversible ones" }, "lead");
    assert.equal(append(d, "RuleAdopted", { quoted: "other words", cmd_ts: rule.ts }).code, 2);
    const adopted = must(d, "RuleAdopted", { quoted: "decide the reversible ones", cmd_ts: rule.ts });
    must(d, "OwnerItemQueued", { item: "I1", kind: "manual", class: "physical", title: "pick one", place: "phone", minutes: 1 });
    assert.equal(append(d, "Note", { kind: "decision", item: "I1", choice: "A", rule: adopted.ts }, "lead").code, 2);
    assert.equal(append(d, "Note", { kind: "decision", item: "I9", choice: "A", rule: adopted.ts }).code, 2);
    assert.equal(append(d, "Note", { kind: "decision", item: "I1", choice: "A", rule: "2020-01-01T00:00:00+05:30" }).code, 2);
    assert.equal(append(d, "Note", { kind: "decision", item: "I1", choice: "A", rule: adopted.ts }).code, 0);
    assert.match(ens(d, ["board"]).out, /## DECIDED FOR YOU\n\n- pick one \(I1\) · chose A/);
    assert.match(ens(d, ["state"]).out, /decided=1/);
    assert.equal(append(d, "CmdAnswer", { item: "I1", choice: "A" }, "lead").code, 2);
    assert.equal(append(d, "CmdAnswer", { item: "I1", choice: "A", owner_words: "A please" }, "lead").code, 0);
  });
});
