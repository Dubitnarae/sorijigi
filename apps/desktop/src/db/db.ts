import { DatabaseSync } from 'node:sqlite'

export type Db = ReturnType<typeof openDb>

export function openDb(path: string) {
  const sql = new DatabaseSync(path)
  sql.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
    CREATE TABLE IF NOT EXISTS change_log (
      id INTEGER PRIMARY KEY, at INTEGER NOT NULL, who TEXT NOT NULL, source TEXT NOT NULL,
      reason TEXT NOT NULL, items TEXT NOT NULL,
      result TEXT NOT NULL DEFAULT 'ok', undone INTEGER NOT NULL DEFAULT 0
    ) STRICT;
    CREATE TABLE IF NOT EXISTS snapshots (
      id INTEGER PRIMARY KEY, at INTEGER NOT NULL, reason TEXT NOT NULL,
      auto INTEGER NOT NULL, data TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS presets (
      id INTEGER PRIMARY KEY, at INTEGER NOT NULL, name TEXT NOT NULL UNIQUE,
      scope TEXT NOT NULL, data TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS strips (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, kind TEXT NOT NULL, grp TEXT NOT NULL,
      place TEXT NOT NULL, protected INTEGER NOT NULL, memo TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS chat (id INTEGER PRIMARY KEY, data TEXT NOT NULL) STRICT;
    CREATE TABLE IF NOT EXISTS ai_usage (
      id INTEGER PRIMARY KEY, at INTEGER NOT NULL, provider TEXT NOT NULL, model TEXT NOT NULL,
      input INTEGER NOT NULL, output INTEGER NOT NULL, cost REAL NOT NULL
    ) STRICT;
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
