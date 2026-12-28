import "../tz.ts";
// The seat-seed secret scan (agent-state SPEC §11.3): patterns ported from awt's SECRETS list. Tokens are built from parts, all obviously fake.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { SECRET_PATTERNS, SECRET_REMOVED, redactSecrets } from "../../src/secrets.ts";

const a = (n: number) => "a".repeat(n);
const CASES: { name: string; hit: string; near: string }[] = [
  { name: "aws-access-key", hit: "AK" + "IA" + "X".repeat(16), near: "AK" + "IA" + "X".repeat(15) },
  { name: "github-token", hit: "gh" + "p_" + a(36), near: "gh" + "p_" + a(35) },
  { name: "github-pat", hit: "github" + "_pat_" + a(20), near: "github" + "_pat_" + a(19) },
  { name: "slack-token", hit: "xo" + "xb-" + "1".repeat(10), near: "xo" + "xb-" + "1".repeat(9) },
  { name: "sk-key", hit: "s" + "k-" + a(20), near: "s" + "k-" + a(19) },
  { name: "private-key", hit: "-----BEGIN " + "RSA PRIVATE" + " KEY-----\nTUlJRXBBSUJBQUtDQVFFQQ\nbGluZSB0d28=\n-----END " + "RSA PRIVATE" + " KEY-----", near: "-----BEGIN " + "RSA PUBLIC" + " KEY-----" },
  { name: "jwt", hit: "ey" + "J" + a(10) + ".ey" + "J" + a(10) + "." + a(10), near: "ey" + "J" + a(10) + ".ey" + "J" + a(10) },
];

describe("redactSecrets", () => {
  it("covers exactly the seven awt patterns", () => {
    assert.deepEqual(SECRET_PATTERNS.map(([n]) => n), CASES.map((c) => c.name));
  });

  for (const c of CASES) {
    it(`${c.name}: replaces a hit and leaves a near miss`, () => {
      const r = redactSecrets(`before ${c.hit} after`);
      assert.equal(r.text, `before ${SECRET_REMOVED} after`);
      assert.deepEqual(r.hits, [{ name: c.name, offset: 7 }]);
      const n = redactSecrets(`before ${c.near} after`);
      assert.equal(n.text, `before ${c.near} after`);
      assert.deepEqual(n.hits, []);
    });
  }

  it("sk- needs a non-alphanumeric character before it", () => {
    assert.equal(redactSecrets("task-" + a(25)).hits.length, 0);
    assert.equal(redactSecrets("(s" + "k-" + a(25) + ")").hits.length, 1);
  });

  it("finds several hits, reports byte offsets, and never returns the secret", () => {
    const t1 = "gh" + "s_" + a(40), t2 = "AK" + "IA" + "Q".repeat(16);
    const r = redactSecrets(`é ${t1} and ${t2}`);
    assert.equal(r.text, `é ${SECRET_REMOVED} and ${SECRET_REMOVED}`);
    assert.deepEqual(r.hits, [{ name: "github-token", offset: 3 }, { name: "aws-access-key", offset: 3 + t1.length + 5 }]);
    assert.ok(!JSON.stringify(r.hits).includes(t1));
  });

  it("a private key block is removed whole, through the END line, with one hit", () => {
    const begin = "-----BEGIN " + "OPENSSH PRIVATE" + " KEY-----", end = "-----END " + "OPENSSH PRIVATE" + " KEY-----";
    const r = redactSecrets(`note\n${begin}\nQUJDREVGR0hJSktMTU5PUA\nUVJTVFVWV1hZWjAxMjM0NQ\n${end}\nafter`);
    assert.equal(r.text, `note\n${SECRET_REMOVED}\nafter`);
    assert.equal(r.hits.length, 1);
  });

  it("a private key with no END line is removed to the end of the text", () => {
    const begin = "-----BEGIN " + "PRIVATE" + " KEY-----";
    const r = redactSecrets(`note\n${begin}\nQUJDREVGR0hJSktMTU5PUA\nmore text`);
    assert.equal(r.text, `note\n${SECRET_REMOVED}`);
    assert.equal(r.hits.length, 1);
  });

  it("an overlapping later match that extends past the first is removed too (no tail survives)", () => {
    // The github_pat_ match ends before the "-"; the sk- match starts inside it (after "_") and runs further.
    const t = "github" + "_pat_" + a(20) + "_s" + "k-" + "B".repeat(25);
    const r = redactSecrets(`x ${t} y`);
    assert.equal(r.text, `x ${SECRET_REMOVED} y`);
    assert.equal(r.hits.length, 1);
    assert.ok(!r.text.includes("BBBB"));
  });

  it("counts overlapping matches once", () => {
    const t = "github" + "_pat_" + a(40);
    const r = redactSecrets(t);
    assert.equal(r.text, SECRET_REMOVED);
    assert.equal(r.hits.length, 1);
  });
});
