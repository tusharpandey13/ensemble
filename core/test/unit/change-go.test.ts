import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { plan, ChangeRefused, goReleaseRefusal } from "../../src/change.ts";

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

const CH = "CH-20261227-6";
const mk = (lines: object[]) => { const p = path.join(dir, `l-${Math.random().toString(36).slice(2)}.jsonl`); fs.writeFileSync(p, lines.map((l) => JSON.stringify(l)).join("\n") + "\n"); return p; };
const rel = (d: object = {}, by = "lead") => ({ ts: TS, by, ev: "CmdRelease", d: { scope: "y", ch: [CH], ...d } });
const verdict = (lg: string, now?: number) => goReleaseRefusal(JSON.stringify(line), lg, now);

test("go (F1): a CmdRelease not written by lead is refused", () => {
  assert.match(verdict(mk([rel({}, "backend")]))!, /CmdRelease/);
});

test("go (F2): an expired release is refused, an unexpired one accepted (clock is a parameter)", () => {
  const lg = mk([rel({ end: "2026-12-27T12:00:00+05:30" })]);
  assert.match(verdict(lg, Date.parse("2026-12-28T00:00:00+05:30"))!, /ended at/);
  assert.equal(verdict(lg, Date.parse("2026-12-27T11:40:00+05:30")), null);
});

test("go (F3): a release settled by CmdRefused (d.cmd_ts = release ts) is refused", () => {
  const lg = mk([rel(), { ts: "2026-12-27T11:40:00+05:30", by: "backend", ev: "CmdRefused", d: { cmd_ts: TS, why: "no" } }]);
  assert.match(verdict(lg)!, /was refused/);
});

test("go (F3): a CmdRefused for another ts does not block the release", () => {
  const lg = mk([rel(), { ts: "2026-12-27T11:40:00+05:30", by: "backend", ev: "CmdRefused", d: { cmd_ts: "2026-01-01T00:00:00+05:30", why: "no" } }]);
  assert.equal(verdict(lg), null);
});

test("go: a CH named only in free text, or a prefix-sibling CH, is refused", () => {
  assert.ok(verdict(mk([{ ts: TS, by: "lead", ev: "CmdRelease", d: { scope: `release ${CH}`, owner_words: CH, ch: ["CH-20261227-7"] } }])));
  assert.ok(verdict(mk([rel({ ch: ["CH-20261227-60"] })])));
});

test("add still refuses a go line", () => {
  assert.throws(() => plan(["add", goFile(line)], {}, "/x/changes.mjs", dir, ledger), ChangeRefused);
});
