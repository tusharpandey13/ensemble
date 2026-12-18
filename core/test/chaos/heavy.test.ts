// C1 (50 writers x 20 appends) and C7 (100 000-line ledger). Kept in one file so they never overlap.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { check, ensAsync, ens, iso, ledgerPath, skip, tmp, ledgerBytes } from "../helpers.ts";

describe("heavy chaos", { skip }, () => {
  it("C1 50 processes x 20 appends at once: 1000 valid lines, no interleaving", async () => {
    const d = tmp("c1");
    const W = 50;
    const N = 20;
    const results: number[] = [];
    await Promise.all(
      Array.from({ length: W }, async (_, w) => {
        for (let i = 0; i < N; i++) {
          const r = await ensAsync(d, ["append", "Note", JSON.stringify({ kind: "c1", w, i, pad: "x".repeat(200) })]);
          results.push(r.code ?? -1);
          if (r.code !== 0) assert.fail(`writer ${w} append ${i}: exit ${r.code}: ${r.err}`);
        }
      }),
    );
    assert.equal(results.length, W * N);
    const text = fs.readFileSync(ledgerPath(d), "utf8");
    assert.ok(text.endsWith("\n"));
    const lines = text.slice(0, -1).split("\n");
    assert.equal(lines.length, W * N, "one line per append");
    const seen = new Set<string>();
    for (const l of lines) {
      const o = JSON.parse(l); // throws on a torn or interleaved line
      assert.equal(o.v, 1);
      assert.equal(o.ev, "Note");
      assert.equal(o.d.kind, "c1");
      assert.equal(o.d.pad.length, 200);
      seen.add(`${o.d.w}/${o.d.i}`);
    }
    assert.equal(seen.size, W * N, "no line lost or duplicated");
    // each writer's own appends stay in order
    const last = new Map<number, number>();
    for (const l of lines) {
      const o = JSON.parse(l);
      assert.ok(o.d.i > (last.get(o.d.w) ?? -1), `writer ${o.d.w} out of order`);
      last.set(o.d.w, o.d.i);
    }
    const r = check(d);
    assert.equal(r.code, 0, r.out);
    assert.ok(!fs.existsSync(path.join(d, ".ledger.lock")), "lock released");
  });

  it("C7 scale: a 100 000-line ledger checks in under 2 s", async () => {
    const d = tmp("c7");
    const target = 100000;
    const start = Date.now() - 3 * 3600 * 1000;
    const span = 3 * 3600 * 1000 - 120000;
    let n = 0;
    let buf: string[] = [];
    const fd = fs.openSync(ledgerPath(d), "w");
    const flush = () => {
      if (buf.length) fs.writeSync(fd, buf.join("\n") + "\n");
      buf = [];
    };
    const put = (ev: string, body: object, by = "backend") => {
      const ts = iso(start + Math.floor((n / target) * span));
      buf.push(`{"ts":"${ts}","by":"${by}","ev":"${ev}","d":${JSON.stringify(body)},"v":1}`);
      n++;
      if (buf.length >= 5000) flush();
    };
    for (let g = 1; g <= 9; g++) put("GoalAdded", { goal: `G${g}` });
    let t = 0;
    while (n < target - 19) {
      const goal = 1 + (t % 9);
      const task = `G${goal}.T${t}`;
      put("TaskAdded", { task, goal: `G${goal}` });
      put("TaskReady", { task });
      put("TaskStarted", { task, run: "r1", agent: `agent-${t % 7}`, budget_min: 30 });
      put("RunEnded", { task, run: "r1", status: "done", commit: "c" + t });
      put("TaskDone", { task, check: "ok" });
      put("Note", { kind: "load", n: t });
      t++;
    }
    for (let g = 1; g <= 9; g++) put("TaskAdded", { task: `G${g}.Open`, goal: `G${g}`, state: "running" }); // open goals need a live task
    while (n < target - 1) put("Note", { kind: "load", n });
    put("BackendTick", { runs: 0, ready: 0, waiting_owner: 0 });
    flush();
    fs.closeSync(fd);
    const lines = fs.readFileSync(ledgerPath(d), "utf8").split("\n").length - 1;
    assert.equal(lines, target);

    const limit = Number(process.env.ENS_SCALE_LIMIT_MS ?? 2000);
    const r = check(d);
    assert.equal(r.code, 0, r.out.slice(0, 500));
    assert.ok(r.ms < limit, `check took ${r.ms} ms (limit ${limit})`);
    // the other readers cope too, with a looser limit
    for (const args of [["state", "--json"], ["board"]]) {
      const x = ens(d, args);
      assert.equal(x.code, 0, `${args[0]}: ${x.err}`);
      assert.ok(x.ms < limit * 5, `${args[0]} took ${x.ms} ms`);
    }
    // append on a big ledger does not rescan it
    const a = ens(d, ["append", "Note", '{"kind":"after-load"}']);
    assert.equal(a.code, 0, a.err);
    assert.ok(a.ms < limit * 2, `append took ${a.ms} ms`);
    assert.equal(ledgerBytes(d) > 5_000_000, true);
  });
});
