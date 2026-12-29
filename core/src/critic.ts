// The first line of a critic result file: `PASS|PASS-WITH-FIXES|FAIL <CH-id> <40-hex sha>`.
export type CriticLine = { verdict: "PASS" | "PASS-WITH-FIXES" | "FAIL"; ch: string | null; sha: string };

const NEW_FORM = /^(PASS-WITH-FIXES|PASS|FAIL) (CH-\d{8}-\d+) ([0-9a-f]{40})$/;
const OLD_FORM = /^(PASS-WITH-FIXES|PASS|FAIL) ([0-9a-f]{40})$/;

/** Parse a critic first line. The fixed form names the CH and the sha. The old form (verdict and sha only) parses with `ch: null`, which never matches a CH. Anything else is null. */
export function parseCriticLine(line: string): CriticLine | null {
  const l = line.replace(/\r$/, "");
  const m = NEW_FORM.exec(l);
  if (m) return { verdict: m[1] as CriticLine["verdict"], ch: m[2], sha: m[3] };
  const o = OLD_FORM.exec(l);
  if (o) return { verdict: o[1] as CriticLine["verdict"], ch: null, sha: o[2] };
  return null;
}

/** Why a critic first line does not clear `ch` at `sha`, or null when it does (verdict PASS or PASS-WITH-FIXES, same CH, same sha). */
export function criticMismatch(firstLine: string, ch: string, sha: string | undefined): string | null {
  const c = parseCriticLine(firstLine);
  if (!c) return `critic first line must be "PASS|PASS-WITH-FIXES|FAIL <CH-id> <40-hex sha>", got ${JSON.stringify(firstLine.slice(0, 80))}`;
  if (c.ch === null) return `critic first line names no CH (old form "${c.verdict} <sha>"); it must be "${c.verdict} ${ch} <sha>"`;
  if (c.verdict === "FAIL") return `critic verdict is FAIL for ${c.ch}`;
  if (c.ch !== ch) return `critic first line names ${c.ch}, the go line is for ${ch}`;
  if (sha === undefined) return `the go line has no sha; the critic line binds ${c.sha}`;
  if (c.sha !== sha) return `critic first line names sha ${c.sha}, the go line has ${sha}`;
  return null;
}
