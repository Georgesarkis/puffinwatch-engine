/**
 * Read-only SQLite with whatever this runtime has: bun:sqlite in the standalone binary, node:sqlite on
 * Node 22+. Node 20 has neither: openSqlite returns null and the caller skips that source.
 */
export interface Sqlite {
  /** The first row of a query, or undefined (bun's null is turned into undefined too). */
  query(sql: string, ...params: string[]): unknown;
  /** Every row of a query. */
  all(sql: string, ...params: string[]): Record<string, unknown>[];
  close(): void;
}

type Stmt = { get(...p: string[]): unknown; all(...p: string[]): unknown[] };

/**
 * Open a database read-only. Never writes and never uses immutable=1 (other apps write live through WAL).
 * Returns null when this runtime has no SQLite (Node 20), or the file can't be opened.
 */
export async function openSqlite(file: string): Promise<Sqlite | null> {
  const dyn = (m: string) => import(/* @vite-ignore */ m) as Promise<Record<string, unknown>>;
  try {
    if (process.versions.bun) {
      const { Database } = (await dyn("bun:sqlite")) as { Database: new (f: string, o: object) => { query(s: string): Stmt; close(): void } };
      const db = new Database(file, { readonly: true });
      return {
        query: (sql, ...p) => db.query(sql).get(...p) ?? undefined, // bun returns null for no row
        all: (sql, ...p) => db.query(sql).all(...p) as Record<string, unknown>[],
        close: () => db.close(),
      };
    }
    const { DatabaseSync } = (await dyn("node:sqlite")) as { DatabaseSync: new (f: string, o: object) => { prepare(s: string): Stmt; close(): void } };
    const db = new DatabaseSync(file, { readOnly: true });
    return {
      query: (sql, ...p) => db.prepare(sql).get(...p) ?? undefined,
      all: (sql, ...p) => db.prepare(sql).all(...p) as Record<string, unknown>[],
      close: () => db.close(),
    };
  } catch {
    return null;
  }
}
