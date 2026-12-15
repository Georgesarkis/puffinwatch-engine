export type AppPaceKind = "ok" | "runs-out" | "at-limit" | "none";

export interface AppLimitRow {
  label: string;
  shortLabel?: string;
  usedPercent: number;
  resets: string;
  pace: AppPaceKind;
  paceText: string;
  paceSub: string;
}
