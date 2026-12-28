import "../tz.ts";
// Language-neutral fixtures for programs of programs: a parent ledger and its sub-ledgers (scripted reads), what check and score must say.
// A fixture: {now, parent: [lines], subs: {path: {lines, reads?: ["fail","ok",...]}}, check: "parent" | <sub path>, tau_hours?, expect}.
// expect: codes [{code, subject?}] must appear; absent [code] must not; neglect {goal: hours}; ranked [{goal, r, expedite?}]; reads n (reads of the sub);
// remote {<ledger>: <ledger>} (check a sub-ledger with the other one as its remote); wakes_nonempty_alarms_on {goal: n}.
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import { fileURLToPath } from "node:url";
import { reduce } from "../../src/reduce.ts";
import { check } from "../../src/check.ts";
import { score } from "../../src/priority.ts";
import { alarmSet } from "../../src/alarms.ts";
import { loadTree, neglectOverrides } from "../../src/tree.ts";
import type { Io } from "../../src/tree.ts";

const DIR = fileURLToPath(new URL("../fixtures/tree/", import.meta.url));
const TOP = "/w/parent";

describe("tree fixtures", () => {
  for (const file of fs.readdirSync(DIR).filter((f) => f.endsWith(".json")).sort()) {
    const fx = JSON.parse(fs.readFileSync(DIR + file, "utf8"));
    test(`${file.replace(/\.json$/, "")}: ${fx.description}`, () => {
      const reads: { [p: string]: number } = {};
      const io: Io = {
        read(d) {
          const s = fx.subs[d];
          if (!s) throw new Error("missing");
          reads[d] = (reads[d] ?? 0) + 1;
          const seq: string[] | undefined = s.reads;
          if (seq && seq[Math.min(reads[d] - 1, seq.length - 1)] === "fail") throw new Error("cannot read");
          return s.lines ?? [];
        },
        confined: () => true,
        real: (p) => p,
        tau: () => undefined,
        sleep: () => {},
      };
      const parent = reduce(fx.parent);
      const tree = loadTree(parent, io, [TOP]);
      const nowMs = Date.parse(fx.now);
      const e = fx.expect;
      let anomalies;
      if (fx.check === "parent") {
        anomalies = check(parent, { now: fx.now, tree, tauHours: fx.tau_hours });
        const over = neglectOverrides(parent, tree, nowMs);
        for (const [g, h] of Object.entries(e.neglect ?? {})) assert.ok(Math.abs((over[g] ?? NaN) - (h as number)) < 0.05, `neglect ${g}: ${over[g]} vs ${h}`);
        const rk = score(parent, fx.now, { tauHours: fx.tau_hours, neglectHours: over });
        for (const w of e.ranked ?? []) {
          const row = rk.ranked.find((r) => r.goal === w.goal);
          assert.ok(row, `ranked ${w.goal}`);
          assert.ok(Math.abs(row.r - w.r) < 0.05, `r of ${w.goal}: ${row.r} vs ${w.r}`);
          if (w.expedite !== undefined) assert.equal(row.expedite, w.expedite);
        }
        for (const [g, n] of Object.entries(e.wakes_nonempty_alarms_on ?? {})) {
          const mine = alarmSet(parent, fx.now, { tree, since: nowMs - 3_600_000 }).alarms.filter((a) => a.goal === g && a.wakes.length > 0);
          assert.equal(mine.length, n, `alarms on ${g} that wake: ${mine.map((a) => a.code).join(",")}`);
        }
      } else {
        const other = reduce(fx.parent);
        const remote: { [l: string]: any } = {};
        for (const l of Object.keys(e.remote ?? {})) remote[e.remote[l]] = other;
        anomalies = check(reduce(fx.subs[fx.check].lines), { now: fx.now, remote });
      }
      for (const c of e.codes ?? []) {
        assert.ok(anomalies.some((a) => a.code === c.code && (c.subject === undefined || a.subject === c.subject)), `want ${c.code} ${c.subject ?? ""}; got: ${anomalies.map((a) => `${a.code}@${a.subject}`).join(" ")}`);
      }
      for (const c of e.absent ?? []) assert.ok(!anomalies.some((a) => a.code === c), `${c} must not appear: ${anomalies.filter((a) => a.code === c).map((a) => a.detail).join("; ")}`);
      if (e.reads !== undefined) assert.equal(reads["/w/sub"], e.reads);
    });
  }
});
