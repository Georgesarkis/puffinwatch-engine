import { createReadStream } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { createInterface } from "node:readline";

/** All *.jsonl files under dir, recursively. Missing dirs yield nothing. With modifiedSince (ms), only files changed since then. */
export async function findJsonl(dir: string, modifiedSince?: number): Promise<string[]> {
  const out: string[] = [];
  async function walk(d: string): Promise<void> {
    let entries;
    try {
      entries = await readdir(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      const p = join(d, ent.name);
      if (ent.isDirectory()) await walk(p);
      else if (ent.isFile() && ent.name.endsWith(".jsonl")) {
        if (modifiedSince !== undefined) {
          try {
            if ((await stat(p)).mtimeMs < modifiedSince) continue;
          } catch {
            continue;
          }
        }
        out.push(p);
      }
    }
  }
  await walk(dir);
  return out.sort();
}

export async function isDir(p: string): Promise<boolean> {
  try {
    return (await stat(p)).isDirectory();
  } catch {
    return false;
  }
}

/** Parse each line of a JSONL file, skipping blank or malformed lines. */
export async function* readJsonl(file: string): AsyncGenerator<unknown> {
  const rl = createInterface({ input: createReadStream(file, { encoding: "utf8" }), crlfDelay: Infinity });
  for await (const line of rl) {
    const t = line.trim();
    if (!t) continue;
    try {
      yield JSON.parse(t);
    } catch {
      // Partial line from a session still being written, or a format change. Skip it.
    }
  }
}

/** A positive count; numeric strings are accepted too, in case a log format starts quoting numbers. */
export const num = (v: unknown): number => {
  const n = typeof v === "string" && v.trim() !== "" ? Number(v) : v;
  return typeof n === "number" && Number.isFinite(n) && n > 0 ? n : 0;
};
export const obj = (v: unknown): Record<string, unknown> | null =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
