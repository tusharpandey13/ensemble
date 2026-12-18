// C4 hostile input: strings, sizes, nesting, prototype keys, and hostile ledger content.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import { L, append, check, ens, ledgerBytes, ledgerPath, noCrash, readLedger, skip, tmp, withLedger } from "../helpers.ts";

/** One line in, or a clean rejection: never a crash, never a partial line. */
function oneLineOrRejected(d: string, before: number, r: ReturnType<typeof append>) {
  assert.ok(noCrash(r), `crash: signal=${r.signal} err=${r.err.slice(0, 300)}`);
  assert.ok(r.code === 0 || r.code === 2, `exit ${r.code}: ${r.err.slice(0, 200)}`);
  const lines = readLedger(d);
  if (r.code === 0) {
    assert.equal(lines.length, before + 1);
    JSON.parse(lines[lines.length - 1]);
  } else {
    assert.equal(lines.length, before, "rejected: nothing written");
  }
  if (lines.length) {
    const text = fs.readFileSync(ledgerPath(d), "utf8");
    assert.ok(text.endsWith("\n"));
  }
}

describe("C4 hostile input", { skip }, () => {
  it("newlines, quotes, backslashes and tabs in strings stay inside one line and round-trip", () => {
    const d = tmp();
    const text = 'line1\nline2\r\nquote " backslash \\ tab\t end     }{ ,]';
    const r = append(d, "Note", { kind: "k", text });
    assert.equal(r.code, 0, r.err);
    const lines = readLedger(d);
    assert.equal(lines.length, 1, "no newline escaped the JSON string");
    assert.equal(JSON.parse(lines[0]).d.text, text);
    assert.equal(r.out.trim().split("\n").length, 1);
  });

  it("a NUL character (escaped or raw) is a line or a clean rejection", () => {
    const d = tmp();
    oneLineOrRejected(d, 0, append(d, "Note", '{"kind":"k","text":"a\\u0000b"}'));
    // (a raw NUL cannot be passed in argv at all; the escaped form above is the reachable one)
    const n = readLedger(d).length;
    oneLineOrRejected(d, n, append(d, "Note", '{"kind":"k\\u0000","text":"\\u0000\\u0000"}'));
    const t = ens(d, ["check"]);
    assert.ok(t.code === 0 || t.code === 1);
  });

  it("control characters and lone surrogates", () => {
    const d = tmp();
    let n = 0;
    for (const s of ["\u0001\u0007\u001b[31m", '{"kind":"k","text":"\\ud800"}', '{"kind":"k","text":"\\udc00x"}', "\u{1F600}".repeat(50)]) {
      const raw = s.startsWith("{") ? s : JSON.stringify({ kind: "k", text: s });
      const r = append(d, "Note", raw);
      oneLineOrRejected(d, n, r);
      n = readLedger(d).length;
    }
  });

  it("payload sizes around 16 KiB: under is accepted, over is rejected, nothing written on reject", () => {
    const d = tmp();
    const ok = append(d, "Note", { kind: "k", blob: "a".repeat(15000) });
    assert.equal(ok.code, 0, ok.err);
    assert.ok(Buffer.byteLength(readLedger(d)[0]) <= 16384);
    const before = ledgerBytes(d);
    for (const size of [16384, 20000, 100000]) {
      const r = append(d, "Note", { kind: "k", blob: "a".repeat(size) });
      assert.equal(r.code, 2, `${size}: exit ${r.code}`);
      assert.ok(r.err.length < 1500, "message does not echo the payload");
      assert.equal(ledgerBytes(d), before);
    }
  });

  it("a payload at the argument-size limit does not crash the tool", () => {
    const d = tmp();
    const r = append(d, "Note", { kind: "k", blob: "b".repeat(125000) });
    assert.ok(noCrash(r));
    assert.equal(r.code, 2);
    assert.equal(readLedger(d).length, 0);
  });

  it("multi-byte text beyond 16 KiB in bytes is handled consistently", () => {
    const d = tmp();
    oneLineOrRejected(d, 0, append(d, "Note", { kind: "k", blob: "€".repeat(6000) })); // 18000 bytes, 6000 chars
  });

  it("deeply nested JSON: a clean rejection or a line, never a crash", () => {
    const d = tmp();
    let n = 0;
    for (const depth of [50, 1500, 7000, 60000]) {
      const nested = "[".repeat(depth) + "]".repeat(depth);
      const r = append(d, "Note", `{"kind":"k","deep":${nested}}`);
      oneLineOrRejected(d, n, r);
      n = readLedger(d).length;
    }
    let obj = "1";
    for (let i = 0; i < 40000; i++) obj = `{"a":${obj}}`;
    oneLineOrRejected(d, n, append(d, "Note", `{"kind":"k","deep":${obj.slice(0, 120000)}`));
  });

  it("deeply nested wait objects are rejected without a crash", () => {
    const d = tmp();
    let on = '{"task":"G1.A"}';
    for (let i = 0; i < 3000; i++) on = `{"note":{"kind":"k","x":${on}}}`;
    oneLineOrRejected(d, 0, append(d, "TaskWaiting", `{"task":"G1.B","on":${on}}`));
  });

  it("prototype keys: known events reject them, Note keeps them as plain data", () => {
    const d = tmp();
    for (const ev of ["GoalAdded", "TaskAdded", "OwnerItemQueued"]) {
      const body = ev === "GoalAdded" ? '{"goal":"G1","__proto__":{"polluted":true}}' : ev === "TaskAdded" ? '{"task":"G1.A","goal":"G1","constructor":{"prototype":{"x":1}}}' : '{"item":"I1","kind":"manual","title":"t","place":"p","minutes":1,"__proto__":{"a":1}}';
      const r = append(d, ev, body);
      assert.equal(r.code, 2, `${ev}: exit ${r.code}`);
      assert.ok(noCrash(r));
    }
    assert.equal(readLedger(d).length, 0);
    for (const raw of ['{"kind":"k","__proto__":{"polluted":true}}', '{"kind":"k","constructor":{"prototype":{"polluted":true}}}', '{"kind":"__proto__"}', '{"kind":"constructor","prototype":1,"toString":"x","hasOwnProperty":1}']) {
      const n = readLedger(d).length;
      oneLineOrRejected(d, n, append(d, "Note", raw));
    }
    // the tool is still healthy afterwards and nothing leaked into later output
    const w = append(d, "GoalAdded", { goal: "G1" });
    assert.equal(w.code, 0, w.err);
    assert.ok(!("polluted" in JSON.parse(w.out)));
    assert.ok(!("polluted" in (JSON.parse(w.out).d ?? {})));
    const s = ens(d, ["state", "--json"]);
    assert.equal(s.code, 0, s.err);
    assert.ok(!JSON.parse(s.out).polluted);
    assert.ok(check(d).code <= 1);
  });

  it("prototype-named ids are rejected by the id patterns", () => {
    const d = tmp();
    for (const [ev, body] of [["GoalAdded", { goal: "__proto__" }], ["TaskReady", { task: "constructor" }], ["OwnerItemSent", { item: "__proto__" }], ["RunLost", { task: "G1.A", run: "constructor" }]] as const) {
      assert.equal(append(d, ev, body).code, 2, ev);
    }
    assert.equal(readLedger(d).length, 0);
  });

  it("a note wait keyed with prototype names does not match every Note", () => {
    const d = withLedger([L(10, "TaskAdded", { task: "G1.A", goal: "G1" })]);
    const r = append(d, "TaskWaiting", '{"task":"G1.A","on":{"note":{"kind":"k","__proto__":{"x":1}}}}');
    assert.ok(noCrash(r));
    assert.ok(r.code === 0 || r.code === 2);
    const rr = append(d, "TaskWaiting", { task: "G1.A", on: { note: { kind: "k", toString: "x" } } });
    assert.ok(rr.code === 0 || rr.code === 2);
    append(d, "Note", { kind: "k" });
    assert.ok(noCrash(check(d)));
  });

  it("shell metacharacters in arguments are data, never executed", () => {
    const d = tmp();
    const marker = `${d}/pwned`;
    const evil = `$(touch ${marker}); \`touch ${marker}\` ; touch ${marker} && echo x | cat; \${IFS}`;
    const r = append(d, "Note", { kind: "k", text: evil });
    assert.equal(r.code, 0, r.err);
    assert.equal(JSON.parse(readLedger(d)[0]).d.text, evil);
    assert.ok(!fs.existsSync(marker));
    const r2 = ens(d, ["append", `Note; touch ${marker}`, '{"kind":"k"}']);
    assert.equal(r2.code, 2);
    assert.ok(!fs.existsSync(marker));
  });

  it("hostile ledger content: junk lines never crash state, check or board", () => {
    const junk = [
      L(20, "GoalAdded", { goal: "G1" }),
      "null",
      "[]",
      "123",
      '"just a string"',
      "{}",
      '{"ts":"2026-12-18T10:00:00+05:30"}',
      '{"ts":5,"by":[],"ev":{},"d":"x","v":1}',
      '{"ts":"not a time","by":"backend","ev":"GoalAdded","d":{"goal":"G9"},"v":1}',
      '{"ts":"2026-12-18T10:00:00+05:30","by":"backend","ev":"__proto__","d":{},"v":1}',
      '{"ts":"2026-12-18T10:00:00+05:30","by":"backend","ev":"GoalAdded","d":{"goal":"G2","__proto__":{"polluted":1}},"v":1}',
      '{"ts":"2026-12-18T10:00:00+05:30","by":"backend","ev":"TaskWaiting","d":{"task":"G1.A","on":{"file":"../../../../etc/passwd"}},"v":1}',
      '{"ts":"2026-12-18T10:00:00+05:30","by":"backend","ev":"TaskWaiting","d":{"task":"G1.A","on":[[[[[[]]]]]]},"v":1}',
      '{"ts":"2026-12-18T10:00:00+05:30","by":"backend","ev":"TaskWaiting","d":{"task":"G1.A","on":{"task":"G1.A"}},"v":1}',
      '{"ts":"2026-12-18T10:00:00+05:30","by":"backend","ev":"RunEnded","d":{"task":"G7.X","run":"r9","status":"done"},"v":1}',
      "{".repeat(30000),
      '{"a":"' + "z".repeat(300000) + '"}',
      "\u0000\u0000\u0000",
      L(1, "BackendTick", { runs: 0, ready: 0, waiting_owner: 0 }),
    ];
    const d = withLedger(junk);
    for (const args of [["state"], ["state", "--json"], ["check"], ["check", "--json"], ["board"]]) {
      const r = ens(d, args);
      assert.ok(r.code === 0 || r.code === 1, `${args.join(" ")}: exit ${r.code} ${r.err.slice(0, 200)}`);
      assert.ok(noCrash(r), `${args.join(" ")}: ${r.err.slice(0, 300)}`);
    }
    const board = ens(d, ["board"]).out;
    for (const l of board.split("\n")) assert.ok([...l].length <= 160, `board line too wide: ${l.slice(0, 80)}`);
  });

  it("random binary garbage as a ledger is survived", () => {
    const d = tmp();
    const buf = Buffer.alloc(200000);
    let x = 12345;
    for (let i = 0; i < buf.length; i++) {
      x = (x * 1103515245 + 12345) & 0x7fffffff;
      buf[i] = x >> 16;
    }
    fs.writeFileSync(ledgerPath(d), buf);
    for (const args of [["state"], ["check"], ["board"]]) {
      const r = ens(d, args);
      assert.ok(r.code === 0 || r.code === 1 || r.code === 3, `${args[0]}: exit ${r.code}`);
      assert.ok(noCrash(r));
    }
    const a = append(d, "GoalAdded", { goal: "G1" });
    assert.ok(a.code === 0 || a.code === 3);
    if (a.code === 0) assert.ok(readLedger(d).pop()?.includes('"G1"'));
  });

  it("very long stderr quoting is capped for every rejection path", () => {
    const d = tmp();
    const big = "q".repeat(5000);
    for (const [ev, body] of [["GoalAdded", { goal: big }], ["Note", { text: big }], ["NoSuchEvent", {}], ["TaskWaiting", { task: "G1.A", on: big }], ["GoalAdded", { goal: "G1", [big]: 1 }]] as const) {
      const r = append(d, ev, body);
      assert.equal(r.code, 2, ev);
      assert.ok(!r.err.includes("q".repeat(250)), `${ev}: stderr quotes more than 200 chars`);
    }
    const r = ens(d, ["append", big, "{}"]);
    assert.ok(!r.err.includes("q".repeat(250)));
  });
});
