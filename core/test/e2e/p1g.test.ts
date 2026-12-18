// P1g through the CLI: owner item ids are allocated under the ledger lock; a reused id is refused.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { append, readLedger, skip, tmp, writeLedger, L } from "../helpers.ts";

const q = { kind: "identity", class: "identity", check: "c", title: "login", place: "the phone", minutes: 2 };
const idOf = (out: string): string => JSON.parse(out.trim().split("\n").pop()!).d.item;

describe("p1g owner item id allocation", { skip }, () => {
  it("no d.item: the next id is allocated and printed", () => {
    const d = tmp();
    const a = append(d, "OwnerItemQueued", q);
    assert.equal(a.code, 0, a.err);
    assert.equal(idOf(a.out), "I1");
    const b = append(d, "OwnerItemQueued", q);
    assert.equal(idOf(b.out), "I2");
    assert.equal(JSON.parse(readLedger(d)[1]).d.item, "I2");
  });
  it("legacy and odd ids count: the highest numeric I<n> in any line wins", () => {
    const d = tmp();
    writeLedger(d, [
      L(30, "OwnerItemQueued", { item: "I61", kind: "identity", title: "t" }, true),
      L(20, "OwnerItemSent", { item: "M4" }, true),
      L(10, "OwnerItemAnswered", { item: "I62" }),
    ]);
    const r = append(d, "OwnerItemQueued", q);
    assert.equal(r.code, 0, r.err);
    assert.equal(idOf(r.out), "I63");
  });
  it("a reused id is refused (exit 2) in every mode, naming d.item and the next free id", () => {
    for (const mode of [undefined, "warn", "enforce", "off"]) {
      const d = tmp();
      if (mode) fs.writeFileSync(path.join(d, "ens.config.json"), JSON.stringify({ prioritizer: mode }));
      assert.equal(append(d, "OwnerItemQueued", { ...q, item: "I7" }).code, 0);
      const r = append(d, "OwnerItemQueued", { ...q, item: "I7" });
      assert.equal(r.code, 2, `${mode}: ${r.err}`);
      assert.match(r.err, /d\.item/);
      assert.match(r.err, /I8/);
      assert.equal(readLedger(d).length, 1);
    }
  });
  it("an id named only by a later event or a legacy line is also taken; other events are unchanged", () => {
    const d = tmp();
    writeLedger(d, [L(10, "OwnerItemWithdrawn", { item: "I5" }, true)]);
    assert.equal(append(d, "OwnerItemQueued", { ...q, item: "I5" }).code, 2);
    assert.equal(append(d, "OwnerItemQueued", { ...q, item: "I9" }).code, 0);
    const a = append(d, "OwnerItemWithdrawn", { item: "I9" });
    assert.equal(a.code, 0, a.err);
  });
  it("an event without d.item is still validated: enforce rejects a missing class", () => {
    const d = tmp();
    fs.writeFileSync(path.join(d, "ens.config.json"), JSON.stringify({ prioritizer: "enforce" }));
    const r = append(d, "OwnerItemQueued", { kind: "identity", title: "t", place: "p", minutes: 1 });
    assert.equal(r.code, 2, r.err);
    assert.match(r.err, /d\.class/);
    assert.equal(readLedger(d).length, 0);
  });
});
