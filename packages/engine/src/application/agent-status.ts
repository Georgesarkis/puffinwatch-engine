/** What the tray icon / menu bar shows. Only times, a team name and a dollar estimate. */
export interface AgentStatus {
  state: "running" | "error" | "unlinked";
  team: string;
  lastUpload: string | null;
  todayUsd: number | null;
  message: string;
  updatedAt: string;
  /** This PuffinWatch's version, shown in the tray menu. */
  version: string;
  /** Cursor: last look at cursor.com that worked, or why it didn't (fixed codes only). Absent when Cursor is off. */
  cursorAt?: string | null;
  cursorProblem?: "no-login" | "expired" | "new-login" | "error" | null;
}

/** Write each update atomically, in the order received. */
export function statusWriter(status: AgentStatus, file?: string) {
  let pending: Promise<void> = Promise.resolve();
  return (patch: Partial<AgentStatus>): void => {
    Object.assign(status, patch, { updatedAt: new Date().toISOString() });
    if (!file) return;
    const text = JSON.stringify(status);
    pending = pending.then(async () => {
      const tmp = `${file}.${process.pid}.tmp`;
      await writeFile(tmp, text);
      await rename(tmp, file);
    }).catch(() => {});
  };
}

import { rename, writeFile } from "node:fs/promises";

