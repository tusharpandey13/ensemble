// `ens change` is configured by the environment: with ENS_CHANGES_TOOL unset it says so and exits 3.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { ens, skip, tmp } from "../helpers.ts";

describe("ens change not configured", { skip }, () => {
  it("without ENS_CHANGES_TOOL: message on stderr, exit 3", () => {
    const d = tmp("chg");
    const r = ens(d, ["change", "check"], { env: { ENS_CHANGES_TOOL: undefined, ENS_CHANGES_ROOTS: undefined } });
    assert.equal(r.code, 3);
    assert.match(r.err, /ens change: not configured on this install \(set ENS_CHANGES_TOOL\)/);
    assert.equal(r.out, "");
  });
});
