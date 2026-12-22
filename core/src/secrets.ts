// The secret scan for seat seeds (agent-state SPEC §11.3). Pure. The patterns are ported exactly from awt's `SECRETS` list
// (the scanner `emit` runs; /awt, `SECRETS = [...]`), so `ens seed` refuses nothing awt would let through and removes what awt refuses.

export const SECRET_PATTERNS: ReadonlyArray<readonly [string, RegExp]> = [
  ["aws-access-key", /AKIA[0-9A-Z]{16}/g],
  ["github-token", /gh[pousr]_[A-Za-z0-9]{36,}/g],
  ["github-pat", /github_pat_[A-Za-z0-9_]{20,}/g],
  ["slack-token", /xox[abprs]-[A-Za-z0-9-]{10,}/g],
  ["sk-key", /(?<![A-Za-z0-9])sk-[A-Za-z0-9_-]{20,}/g],
  // The whole block: from BEGIN through the END line, or to the end of the text when there is no END (awt refuses the text; the seed removes it).
  ["private-key", /-----BEGIN [A-Z ]*PRIVATE KEY-----(?:[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----|[\s\S]*)/g],
  ["jwt", /eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g],
];

export const SECRET_REMOVED = "[secret removed]";

/** One hit: the pattern name and the UTF-8 byte offset of its start in the scanned text. Never the matched text. */
export type SecretHit = { name: string; offset: number };

/** Replace every secret match with `[secret removed]`. Overlapping matches count once (the earliest wins, then the longest). */
export function redactSecrets(text: string): { text: string; hits: SecretHit[] } {
  const found: { name: string; start: number; end: number }[] = [];
  for (const [name, rx] of SECRET_PATTERNS) {
    for (const m of text.matchAll(rx)) found.push({ name, start: m.index!, end: m.index! + m[0].length });
  }
  if (found.length === 0) return { text, hits: [] };
  found.sort((a, b) => a.start - b.start || b.end - a.end);
  const hits: SecretHit[] = [];
  let out = "";
  let at = 0;
  for (const f of found) {
    if (f.start < at) { at = Math.max(at, f.end); continue; } // inside or overlapping an earlier hit: extend the removed span
    out += text.slice(at, f.start) + SECRET_REMOVED;
    hits.push({ name: f.name, offset: Buffer.byteLength(text.slice(0, f.start), "utf8") });
    at = f.end;
  }
  return { text: out + text.slice(at), hits };
}
