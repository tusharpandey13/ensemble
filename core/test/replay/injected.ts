// Runs the injected cases (./injected/NN-name/) against `ens wakes` and the reference delivery simulator.
//   node injected.ts --core <dir holding ens.ts> [--cases <dir>] [--only 7]
// Prints one JSON line per case {"t":"case",...} and one {"t":"result",...}. Each case has two parts:
//   core:   `ens wakes --json` after each step (the open reasons, mode, keys): this is the real code under test;
//   module: the case's delivery expectation, checked against sim.ts (the rules of spec 2.6), because ens-wake is not built yet.
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { mkTemp, readLedger, runEns, runWakes } from "./lib.ts";
import type { EnsRunner, StepRes, Wake } from "./lib.ts";
import { simulate } from "./sim.ts";

function arg(name: string, dflt?: string): string | undefined {
  const i = process.argv.indexOf("--" + name);
  return i >= 0 ? process.argv[i + 1] : dflt;
}
const sub = (s: string, d1: string, d2: string) => s.replaceAll("{{DIR}}", d1).replaceAll("{{DIR2}}", d2);
const epoch = (s: string | null | undefined) => (s ? Date.parse(s) : NaN);

type Want = { kind?: string; to?: string; subject?: string; since?: string | null; parked?: string | null };

function matchWake(w: Wake, x: Want, lenient = false): boolean {
  if (x.kind !== undefined && w.kind !== x.kind) return false;
  if (x.to !== undefined && w.to !== x.to && !(lenient && w.to === "backend" && x.to.startsWith("backend:"))) return false;
  if (x.subject !== undefined && w.subject !== x.subject) return false;
  if (x.parked !== undefined && w.parked !== x.parked) return false;
  if (x.since !== undefined) {
    if (x.since === null) { if (w.since !== null) return false; }
    else if (!(epoch(w.since) === epoch(x.since))) return false;
  }
  return true;
}

/** Every wanted reason has its own match, and no reason is left over. */
function sameSet(wakes: Wake[], want: Want[], lenient = false): string | null {
  const left = wakes.slice();
  for (const x of want) {
    const i = left.findIndex((w) => matchWake(w, x, lenient));
    if (i < 0) return `no reason matches ${JSON.stringify(x)}; got ${JSON.stringify(wakes.map((w) => ({ kind: w.kind, to: w.to, subject: w.subject, since: w.since, parked: w.parked })))}`;
    left.splice(i, 1);
  }
  return left.length ? `unexpected reasons: ${JSON.stringify(left.map((w) => w.key))}` : null;
}

async function main() {
  const core = arg("core")!;
  const casesDir = arg("cases", fileURLToPath(new URL("./injected", import.meta.url)))!;
  const only = arg("only");
  const r: EnsRunner = { ensTs: path.join(core, "ens.ts"), node: process.execPath, shim: fileURLToPath(new URL("./clock-shim.mjs", import.meta.url)) };
  const names = fs.readdirSync(casesDir).filter((n) => /^\d\d-/.test(n)).sort();
  let passCore = 0, passLenient = 0, passModule = 0, total = 0, crashes = 0;
  const results: any[] = [];
  for (const nm of names) {
    if (only && !nm.startsWith(only.padStart(2, "0"))) continue;
    total++;
    const cdir = path.join(casesDir, nm);
    const c = JSON.parse(fs.readFileSync(path.join(cdir, "case.json"), "utf8"));
    const d1 = mkTemp("ens-inj-"), d2 = mkTemp("ens-inj2-");
    const ledgerRaw = sub(fs.readFileSync(path.join(cdir, "ledger.jsonl"), "utf8"), d1, d2).split("\n").filter((x) => x !== "");
    const ledger2Raw = fs.existsSync(path.join(cdir, "ledger2.jsonl")) ? sub(fs.readFileSync(path.join(cdir, "ledger2.jsonl"), "utf8"), d1, d2).split("\n").filter((x) => x !== "") : null;
    const fails: string[] = [];
    const lenientFails: string[] = []; // failures that remain when the role `backend` is accepted for `backend:<goal>`
    const stepRes: StepRes[] = [];
    const keysBy = new Map<string, string[]>();
    let snapshot: string | null = null;
    const ledgerPath = path.join(d1, "ledger.jsonl");
    const writeLedger = (n: number) => fs.writeFileSync(ledgerPath, ledgerRaw.slice(0, n).join("\n") + "\n");
    if (ledger2Raw) fs.writeFileSync(path.join(d2, "ledger.jsonl"), ledger2Raw.join("\n") + "\n");
    for (const s of c.steps) {
      const nowMs = Date.parse(s.now);
      const cfg = s.config !== undefined ? s.config : c.config ?? {};
      const full = c.config_exact || s.config !== undefined ? cfg : { ...cfg, wake: "deliver" };
      fs.writeFileSync(path.join(d1, "ens.config.json"), sub(JSON.stringify(full), d1, d2));
      for (const [f, text] of Object.entries<string>(s.files ?? {})) fs.writeFileSync(path.join(d1, f), sub(text, d1, d2));
      if (ledger2Raw && s.lines2 !== undefined) fs.writeFileSync(path.join(d2, "ledger.jsonl"), ledger2Raw.slice(0, s.lines2).join("\n") + "\n");
      if (s.tamper === "restore") fs.writeFileSync(ledgerPath, snapshot!);
      else if (!snapshot || s.lines !== undefined || s.rewrite) writeLedger(s.lines ?? ledgerRaw.length);
      if (s.rewrite) { const t = fs.readFileSync(ledgerPath); fs.rmSync(ledgerPath); fs.writeFileSync(ledgerPath, t); }
      if (s.anchor) { // seed the anchor the way the CLI does: the first append trusts the ledger as it is
        const a = await runEns(r, d1, ["append", "Note", '{"kind":"anchor-seed"}', "--by", "backend"], nowMs);
        if (a.code !== 0) fails.push(`${s.label}: anchor seed failed: ${a.err.slice(0, 160)}`);
        snapshot = fs.readFileSync(ledgerPath, "utf8");
      }
      if (typeof s.tamper === "string" && s.tamper.startsWith("truncate:")) {
        const k = Number(s.tamper.slice(9));
        const ls = fs.readFileSync(ledgerPath, "utf8").split("\n").filter((x) => x !== "");
        fs.writeFileSync(ledgerPath, ls.slice(0, ls.length - k).join("\n") + "\n");
      } else if (typeof s.tamper === "string" && s.tamper.startsWith("alter:")) {
        const k = Number(s.tamper.slice(6));
        const ls = fs.readFileSync(ledgerPath, "utf8").split("\n").filter((x) => x !== "");
        ls[k - 1] = ls[k - 1].replace("ok", "OK");
        fs.writeFileSync(ledgerPath, ls.join("\n") + "\n");
      }
      const nLines = fs.readFileSync(ledgerPath, "utf8").split("\n").filter((x) => x !== "").length;
      const res = await runWakes(r, d1, nowMs, s.agents ?? null);
      if (res.code !== 0 || !res.out) { crashes++; fails.push(`${s.label}: ens wakes exit ${res.code}: ${res.err.slice(0, 200)}`); continue; }
      const out = res.out;
      stepRes.push({ n: s.tamper === "restore" ? nLines : nLines, nowMs, tick: false, mode: out.mode, wakes: out.wakes, code: res.code, ms: res.ms, err: "", clockOk: true });
      keysBy.set(s.label, out.wakes.map((w) => w.key).sort());
      const e = s.expect ?? {};
      if (e.mode !== undefined && out.mode !== e.mode) fails.push(`${s.label}: mode ${out.mode}, want ${e.mode}`);
      if (e.n_wakes !== undefined && out.wakes.length !== e.n_wakes) fails.push(`${s.label}: ${out.wakes.length} reasons, want ${e.n_wakes}`);
      if (e.wakes) {
        const bad = sameSet(out.wakes, e.wakes);
        if (bad) { fails.push(`${s.label}: ${bad}`); if (sameSet(out.wakes, e.wakes, true)) lenientFails.push(`${s.label}: ${bad}`); }
      }
      if (e.same_keys_as) { const a = keysBy.get(e.same_keys_as); if (JSON.stringify(a) !== JSON.stringify(keysBy.get(s.label))) fails.push(`${s.label}: keys differ from ${e.same_keys_as}: ${JSON.stringify(a)} vs ${JSON.stringify(keysBy.get(s.label))}`); }
      if (e.next_deadline && !(epoch(out.next_deadline) === epoch(e.next_deadline))) fails.push(`${s.label}: next_deadline ${out.next_deadline}, want ${e.next_deadline}`);
      if (out.mode !== "hold" && !out.wakes.every((w) => /^[a-z-]+:.+:[0-9a-f]{12}$|^alarm:/.test(w.key))) fails.push(`${s.label}: a key is not kind:subject:<12 hex>`);
    }
    // module part: the delivery rules over the same steps
    let moduleNote = "no delivery expectation";
    const mfails: string[] = [];
    if (c.module) {
      const labels: string[] = c.module.steps ?? c.steps.map((s: any) => s.label);
      const pick = c.steps.map((s: any, i: number) => ({ s, i })).filter(({ s }: any) => labels.includes(s.label));
      const steps = pick.map(({ i }: any) => stepRes[i]).filter(Boolean) as StepRes[];
      const ops: any = {};
      pick.forEach(({ s }: any, j: number) => { if (c.module.ops?.[s.label]) ops[j] = c.module.ops[s.label]; });
      const lines = readLedger(ledgerPath);
      const sim = simulate(steps, lines, ops);
      const m = c.module.expect;
      if (m.total !== undefined && sim.msgs.length !== m.total) mfails.push(`${sim.msgs.length} messages, want ${m.total}: ${JSON.stringify(sim.msgs.map((x) => [x.kind, x.to, x.keys.length]))}`);
      if (m.kinds) for (const [k, n] of Object.entries<number>(m.kinds)) { const g = sim.msgs.filter((x) => x.kind === k).length; if (g !== n) mfails.push(`${g} ${k} messages, want ${n}`); }
      m.messages?.forEach((x: any, i: number) => {
        const g = sim.msgs[i];
        if (!g) { mfails.push(`message ${i + 1} missing`); return; }
        if (x.kind && g.kind !== x.kind) mfails.push(`message ${i + 1}: kind ${g.kind}, want ${x.kind}`);
        if (x.to && g.to !== x.to) mfails.push(`message ${i + 1}: to ${g.to}, want ${x.to}`);
        if (x.keys !== undefined && g.keys.length !== x.keys) mfails.push(`message ${i + 1}: ${g.keys.length} keys, want ${x.keys}`);
        if (x.carried !== undefined && (g.carried?.length ?? 0) !== x.carried) mfails.push(`message ${i + 1}: carried ${g.carried?.length ?? 0}, want ${x.carried}`);
      });
      moduleNote = mfails.length ? "FAIL" : "ok against sim.ts";
    }
    // a lenient pass: the only failures are the role name (`backend` where the spec prints `backend:<goal>`), and the module part holds with `to` ignored
    const onlyTo = fails.length > 0 && fails.every((f) => lenientFails.length === 0 || !lenientFails.includes(f)) && lenientFails.length === 0 && fails.every((f) => /no reason matches/.test(f));
    const coreOk = fails.length === 0, modOk = mfails.length === 0 || mfails.every((m) => /: to backend/.test(m));
    if (coreOk) passCore++;
    if (coreOk || onlyTo) passLenient++;
    if (modOk) passModule++;
    results.push({ t: "case", id: c.id, name: c.name, title: c.title, level: c.level, core: coreOk ? "pass" : onlyTo ? "FAIL(role-name-only)" : "FAIL", module_sim: c.module ? (modOk ? "pass" : "FAIL") : "n/a", core_fails: fails, module_fails: mfails, module_only: c.module_only, note: moduleNote });
    process.stdout.write(JSON.stringify(results[results.length - 1]) + "\n");
    fs.rmSync(d1, { recursive: true, force: true });
    fs.rmSync(d2, { recursive: true, force: true });
    fs.rmSync(d1 + ".agents.json", { force: true });
  }
  process.stdout.write(JSON.stringify({ t: "result", cases: total, core_pass_strict: passCore, core_pass_lenient_role: passLenient, module_sim_pass: passModule, crashes, all_pass: passCore === total && passModule === total }) + "\n");
}
main().catch((e) => { process.stderr.write(String(e?.stack ?? e) + "\n"); process.exit(1); });
