import "../tz.ts";
// The 24 injected cases of the Wakes section of core/SPEC.md, run through the replay harness (core/test/replay/injected.ts).
// Each case is a fixture under core/test/replay/injected/: a ledger, steps, agent statuses and the expected reasons. The core part
// runs the real `ens wakes`; the delivery part runs the reference simulator, because the ens-wake module is not built yet.
import { describe, it } from "node:test";
import * as assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const CORE = fileURLToPath(new URL("../..", import.meta.url));
const HARNESS = path.join(CORE, "test", "replay", "injected.ts");

const r = spawnSync(process.execPath, [HARNESS, "--core", CORE], { encoding: "utf8", timeout: 600_000, maxBuffer: 32 << 20 });
const rows = r.stdout.split("\n").filter((l) => l.startsWith("{")).map((l) => JSON.parse(l));
const cases = rows.filter((x) => x.t === "case");

describe("wake gate injected cases (spec 5.2)", () => {
  it("runs all 24 cases without crashing", () => {
    assert.equal(r.status, 0, r.stderr.slice(0, 500));
    assert.equal(cases.length, 24);
  });
  for (const c of cases) {
    it(`#${c.id} ${c.name}: ${c.title}`, () => {
      assert.deepEqual(c.core_fails, []);
      assert.deepEqual(c.module_fails, []);
      assert.equal(c.core, "pass");
    });
  }
});
