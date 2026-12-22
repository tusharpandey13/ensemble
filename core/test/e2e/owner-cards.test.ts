// owner_cards: an owner item with a shell `command` outside identity/physical goes through the tap route. Through the CLI.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { append, readLedger, skip, tmp } from "../helpers.ts";

const base = { kind: "manual", class: "root_host", title: "t", place: "p", minutes: 5, check: "c" };
function setup(mode?: string) {
  const dir = tmp("cards");
  if (mode !== undefined) fs.writeFileSync(path.join(dir, "ens.config.json"), JSON.stringify({ owner_cards: mode }));
  return dir;
}
const queued = (dir: string) => readLedger(dir).filter((l) => JSON.parse(l).ev === "OwnerItemQueued").length;

describe("owner_cards", { skip }, () => {
  it("default warn: the line is written, stderr says how to fix", () => {
    const dir = setup();
    const r = append(dir, "OwnerItemQueued", { ...base, command: "sudo systemctl restart x" });
    assert.equal(r.code, 0, r.err);
    assert.match(r.err, /owner cards:/);
    assert.match(r.err, /tap/);
    assert.match(r.err, /owner_cards":"enforce"/);
    assert.equal(queued(dir), 1);
  });

  it("enforce: exit 2 and nothing written", () => {
    const dir = setup("enforce");
    const r = append(dir, "OwnerItemQueued", { ...base, command: "sudo systemctl restart x" });
    assert.equal(r.code, 2, r.err);
    assert.match(r.err, /owner cards:/);
    assert.equal(queued(dir), 0);
  });

  it("off: no warning, written", () => {
    const dir = setup("off");
    const r = append(dir, "OwnerItemQueued", { ...base, command: "ls" });
    assert.equal(r.code, 0, r.err);
    assert.doesNotMatch(r.err, /owner cards:/);
  });

  it("enforce: kind identity cannot carry a root_host command (class decides)", () => {
    const dir = setup("enforce");
    const r = append(dir, "OwnerItemQueued", { ...base, kind: "identity", command: "sudo systemctl restart x" });
    assert.equal(r.code, 2, r.err);
    assert.equal(queued(dir), 0);
  });

  for (const [k, v] of [["class", "identity"], ["class", "physical"]]) {
    it(`enforce: ${k} ${v} with a command is fine`, () => {
      const dir = setup("enforce");
      const r = append(dir, "OwnerItemQueued", { ...base, [k]: v, command: "gh auth login" });
      assert.equal(r.code, 0, r.err);
      assert.doesNotMatch(r.err, /owner cards:/);
    });
  }

  it("enforce: tap and no command is fine", () => {
    const dir = setup("enforce");
    const r = append(dir, "OwnerItemQueued", { ...base, tap: "CH-60/FILEinst" });
    assert.equal(r.code, 0, r.err);
    assert.doesNotMatch(r.err, /owner cards:/);
    assert.equal(queued(dir), 1);
  });

  it("a bad owner_cards value is a config error", () => {
    const dir = setup("strict");
    const r = append(dir, "OwnerItemQueued", { ...base, tap: "x" });
    assert.notEqual(r.code, 0);
    assert.match(r.err, /owner_cards must be/);
  });
});
