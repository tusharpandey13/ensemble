// P1g chaos: concurrent OwnerItemQueued without ids get distinct ids.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { ensAsync, skip, tmp } from "../helpers.ts";

const q = { kind: "identity", class: "identity", check: "c", title: "login", place: "the phone", minutes: 2 };
const idOf = (out: string): string => JSON.parse(out.trim().split("\n").pop()!).d.item;

describe("p1g concurrent id allocation", { skip }, () => {
  it("concurrent appends without ids all get distinct ids", async () => {
    const d = tmp();
    const rs = await Promise.all(Array.from({ length: 12 }, () => ensAsync(d, ["append", "OwnerItemQueued", JSON.stringify(q)])));
    for (const r of rs) assert.equal(r.code, 0, r.err);
    const ids = rs.map((r) => idOf(r.out));
    assert.equal(new Set(ids).size, 12);
    assert.deepEqual([...ids].sort((x, y) => Number(x.slice(1)) - Number(y.slice(1))), Array.from({ length: 12 }, (_, i) => `I${i + 1}`));
  });
});
