/** Checks that guard the ledger's integrity or the owner's taps. `checks_off` refuses these by name: no config can silence them. */
export const NON_SKIPPABLE: readonly string[] = ["bad-line", "bypass", "check-failed", "duplicate-lineage", "ledger-cycle", "ledger-depth", "ledger-tampered", "owner-tap", "time-backwards"];

/** Checks that no longer exist. `checks_off` still accepts these names, with one warning, so an old config keeps working. */
export const RETIRED_CHECKS: readonly string[] = ["idle-with-work", "judge-due", "stalled-goal"];

/** Every check `ens check` can report, by its anomaly code. `checks_off` in ens.config.json may name any of these and nothing else. */
export const CHECK_NAMES: readonly string[] = [
  "bad-line", "brief-changed", "budget-cap", "bypass", "check-failed", "cleared-wait", "dead-wait", "duplicate-lineage", "expired-cmd", "expired-hold", "goal-cycle",
  "handoff_size", "ledger-cycle", "ledger-depth", "ledger-tampered", "lowered-under-alarm", "no-outcome",
  "old-item", "open-run", "owed-overdue", "owner-order", "owner-tap", "pending-cmd", "program-empty", "program-unreadable", "rework-loop",
  "time-backwards", "top-share", "unsent-item", "untyped-wait", "wait-cycle", "wake-rate",
];
