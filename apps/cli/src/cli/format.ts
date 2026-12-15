export const fmtTokens = (n: number): string =>
  n >= 1e9
    ? `${(n / 1e9).toFixed(2)}B`
    : n >= 1e6
      ? `${(n / 1e6).toFixed(1)}M`
      : n >= 1e3
        ? `${(n / 1e3).toFixed(1)}k`
        : `${Math.round(n)}`;

export const fmtUsd = (n: number | null): string => (n === null ? "n/a" : `$${n.toFixed(2)}`);

export const fmtTime = (d: Date): string => d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

export function fmtDuration(ms: number): string {
  const m = Math.max(0, Math.round(ms / 60_000));
  const h = Math.floor(m / 60);
  return h > 0 ? `${h}h ${m % 60}m` : `${m}m`;
}

export function bar(fraction: number, width = 20): string {
  const f = Math.max(0, Math.min(1, fraction));
  const full = Math.round(f * width);
  return "█".repeat(full) + "░".repeat(width - full);
}

/** Render rows as an aligned text table. Columns listed in rightAlign are right-aligned. */
export function table(head: string[], rows: string[][], rightAlign: number[] = []): string {
  const all = [head, ...rows];
  const widths = head.map((_, i) => Math.max(...all.map((r) => (r[i] ?? "").length)));
  const line = (r: string[]) =>
    r.map((c, i) => (rightAlign.includes(i) ? c.padStart(widths[i]!) : c.padEnd(widths[i]!))).join("  ");
  return [line(head), widths.map((w) => "─".repeat(w)).join("  "), ...rows.map(line)].join("\n");
}

/** "07:04" for today, "Thu 07:04" for another day. */
export function fmtWhen(d: Date, now: Date = new Date()): string {
  const sameDay = d.toDateString() === now.toDateString();
  return sameDay ? fmtTime(d) : `${d.toLocaleDateString([], { weekday: "short" })} ${fmtTime(d)}`;
}
