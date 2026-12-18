// Preloaded with `node --import`: freezes the clock at ENS_NOW (epoch seconds) so `ens wakes` is deterministic.
// The core's CLI reads ENS_NOW only in `ens verify`; this makes every command see it. Harness-side only, the core is untouched.
const fixed = Number(process.env.ENS_NOW) * 1000;
if (Number.isFinite(fixed)) {
  const Real = Date;
  class FrozenDate extends Real {
    constructor(...a) { if (a.length === 0) super(fixed); else super(...a); }
    static now() { return fixed; }
  }
  globalThis.Date = FrozenDate;
}
