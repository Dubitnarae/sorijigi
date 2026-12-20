import { DatabaseSync } from 'node:sqlite'

export type Db = ReturnType<typeof openDb>

export function openDb(path: string) {
  const sql = new DatabaseSync(path)
  sql.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
  `)
  const get = sql.prepare('SELECT value FROM settings WHERE key = ?')
  const put = sql.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)')
  return {
    sql,
    getSetting: (key: string) => get.get(key)?.value as string | undefined,
    setSetting: (key: string, value: string) => void put.run(key, value),
    close: () => sql.close(),
  }
}
