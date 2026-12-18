// Cost check of spec 5.3: `ens wakes` wall time at 3.3k and 30k lines (synthetic ledgers, built here from a fixed seed).
//   node bench.ts --core <dir holding ens.ts> [--runs 7]
// The timings come from a monotonic timer around the child process; they are the one non-deterministic output of this folder.
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { isoIst, mkTemp, runWakes } from "./lib.ts";
import type { EnsRunner } from "./lib.ts";

const T0 = Date.parse("2026-12-18T00:00:00+05:30");
function synth(targetLines: number): string[] {
  let seed = 12345;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  const out: string[] = [];
  let t = T0;
  const put = (by: string, ev: string, d: any) => { t += 20_000; out.push(JSON.stringify({ ts: isoIst(t), by, ev, d, v: 1 })); };
  for (let g = 1; g <= 12; g++) put("backend", "GoalAdded", { goal: `G${g}`, text: `goal ${g}` });
  const ids: string[] = [];
  let i = 0;
  while (out.length < targetLines) {
    const g = 1 + Math.floor(rnd() * 12);
    const id = `G${g}.T${++i}`;
    put("backend", "TaskAdded", { task: id, goal: `G${g}`, title: "t" });
    const r = rnd();
    if (r < 0.1 && ids.length > 0) { // wait on an earlier task: some of these clear
      put("backend", "TaskWaiting", { task: id, on: { task: ids[Math.floor(rnd() * ids.length)] } });
    } else {
      const agent = `${String(i).padStart(8, "0")}-0000-4000-8000-000000000000`;
      put("backend", "TaskStarted", { task: id, run: "r1", agent });
      if (r < 0.97) { put("backend", "RunEnded", { task: id, run: "r1", status: "done" }); put("backend", "TaskDone", { task: id, check: "ok" }); }
    }
    ids.push(id);
  }
  return out;
}

async function main() {
  const i = process.argv.indexOf("--core");
  const core = process.argv[i + 1];
  const runsI = process.argv.indexOf("--runs");
  const runs = runsI >= 0 ? Number(process.argv[runsI + 1]) : 7;
  const r: EnsRunner = { ensTs: path.join(core, "ens.ts"), node: process.execPath, shim: fileURLToPath(new URL("./clock-shim.mjs", import.meta.url)) };
  for (const n of [3300, 30000]) {
    const dir = mkTemp("ens-bench-");
    const lines = synth(n);
    fs.writeFileSync(path.join(dir, "ledger.jsonl"), lines.join("\n") + "\n");
    fs.writeFileSync(path.join(dir, "ens.config.json"), JSON.stringify({ wake: "deliver" }));
    const now = Date.parse(JSON.parse(lines[lines.length - 1]).ts) + 3_600_000;
    const ms: number[] = [];
    let nWakes = -1, code = 0;
    for (let k = 0; k < runs; k++) {
      const res = await runWakes(r, dir, now, null);
      ms.push(res.ms); code = res.code; nWakes = res.out?.wakes.length ?? -1;
    }
    ms.sort((a, b) => a - b);
    process.stdout.write(JSON.stringify({ t: "bench", lines: lines.length, runs, exit: code, wakes: nWakes, ms_min: ms[0], ms_median: ms[Math.floor(ms.length / 2)], ms_max: ms[ms.length - 1], under_1s: ms[ms.length - 1] < 1000 }) + "\n");
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
main().catch((e) => { process.stderr.write(String(e?.stack ?? e) + "\n"); process.exit(1); });
