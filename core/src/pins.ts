// Pure: parse a pins file (a Markdown table whose rows start with a step name and hold a sha256).
import { RE_SHA, RE_STEP } from "./events.ts";

/** step -> the sha256 in each row for that step. A row: `| STEP | ... | <64 hex> ... |`; the first 64-hex word in the row is its hash. */
export function parsePins(text: string): { [step: string]: string[] } {
  const out: { [step: string]: string[] } = Object.create(null);
  for (const line of text.split("\n")) {
    if (!line.startsWith("|")) continue;
    const step = (line.split("|")[1] ?? "").replace(/[`*]/g, "").trim().split(/\s+/)[0] ?? "";
    if (!RE_STEP.test(step)) continue;
    const m = /(?<![0-9a-fA-F])[0-9a-fA-F]{64}(?![0-9a-fA-F])/.exec(line);
    if (!m) continue;
    const sha = m[0].toLowerCase();
    if (!RE_SHA.test(sha)) continue;
    (out[step] ??= []).push(sha);
  }
  return out;
}
