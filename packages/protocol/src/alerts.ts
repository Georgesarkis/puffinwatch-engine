/**
 * Alert rules as the phone and the website see them (GET/POST /api/app/alerts). The logic that decides
 * what is due is decided by the server; only the shapes live here.
 */

/** "plan:claude-oauth-usage:default" or "tool:cursor". */
export type AlertRuleKey = string;

export interface AlertRule {
  key: AlertRuleKey;
  /** Any alert for this subscription at all. */
  on: boolean;
  /** Alert when a limit window (5-hour, weekly) reaches this percent (1-99). Plans only; null for tools. */
  atPercent: number | null;
  /** Alert when this month's estimated spend passes this amount. null = off. Tools only. */
  spendUsd: number | null;
}

/** GET /api/app/alerts: one row per subscription or tool the person has, with its rule. Same list as the website. */
export interface AppAlertItem {
  key: AlertRuleKey;
  /** "Claude Pro · main login", "Cursor" */
  name: string;
  kind: "plan" | "tool";
  rule: AlertRule;
}

export interface AppAlerts {
  /** Alerts are part of Pro (on for everyone until billing). */
  allowed: boolean;
  /** Also send alerts by email to the sign-in address. */
  email: boolean;
  items: AppAlertItem[];
}
