import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { plan, ChangeRefused } from "../../src/change.ts";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "chgo-"));
const TS = "2026-12-27T11:35:23+05:30";
const ledger = path.join(dir, "ledger.jsonl");
fs.writeFileSync(ledger, [
  JSON.stringify({ ts: "2026-12-27T10:00:00+05:30", by: "lead", ev: "CmdRelease", d: { scope: "x", ch: ["CH-20261227-1"] } }),
  JSON.stringify({ ts: TS, by: "lead", ev: "CmdRelease", d: { scope: "y", ch: ["CH-20261227-6"] } }),
].join("\n") + "\n");
const goFile = (o: object) => { const p = path.join(dir, `go-${Math.random().toString(36).slice(2)}.json`); fs.writeFileSync(p, JSON.stringify(o)); return p; };
const go = (o: object) => plan(["go", goFile(o)], {}, "/x/changes.mjs", dir, ledger);
const line = { kind: "go", id: "CH-20261227-6", by: "ceo 673b44dc release bus/b8c11588 (ledger 5240)", owner_ref: TS };

test("go: a real release is accepted and fed to changes.mjs add", () => {
  const p = go(line);
  assert.deepEqual(p.argv, ["/x/changes.mjs", "add", "-"]);
  assert.equal(JSON.parse(p.input!).id, "CH-20261227-6");
});

test("go: no release for the CH id is refused", () => {
  assert.throws(() => go({ ...line, id: "CH-20261227-9" }), (e: Error) => e instanceof ChangeRefused && /no CmdRelease for CH-20261227-9/.test(e.message));
});

test("go: owner_ref that is not the release ts is refused, naming the field", () => {
  assert.throws(() => go({ ...line, owner_ref: "2026-12-27T10:00:00+05:30" }), (e: Error) => e instanceof ChangeRefused && /owner_ref/.test(e.message));
});

test("add still refuses a go line", () => {
  assert.throws(() => plan(["add", goFile(line)], {}, "/x/changes.mjs", dir, ledger), ChangeRefused);
});
