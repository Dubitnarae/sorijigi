import { copyFileSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

export type Db = ReturnType<typeof openDb>

const SCHEMA = `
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
  CREATE TABLE IF NOT EXISTS outcomes (
    log INTEGER PRIMARY KEY, at INTEGER NOT NULL, data TEXT NOT NULL
  ) STRICT;
  CREATE TABLE IF NOT EXISTS ai_usage (
    id INTEGER PRIMARY KEY, at INTEGER NOT NULL, provider TEXT NOT NULL, model TEXT NOT NULL,
    input INTEGER NOT NULL, output INTEGER NOT NULL, cost REAL NOT NULL
  ) STRICT;
`

export function openDb(path: string) {
  const sql = new DatabaseSync(path)
  try {
    sql.exec(SCHEMA)
  } catch (e) {
    sql.close() // 열어 둔 채면 상한 파일을 치울 수 없다
    throw e
  }
  const get = sql.prepare('SELECT value FROM settings WHERE key = ?')
  const put = sql.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)')
  return {
    sql,
    getSetting: (key: string) => get.get(key)?.value as string | undefined,
    setSetting: (key: string, value: string) => {
      put.run(key, value)
    },
    close: () => sql.close(),
  }
}

const BACKUPS = 4
const folder = (path: string) => join(dirname(path), 'backup')
const backups = (path: string) =>
  existsSync(folder(path))
    ? readdirSync(folder(path))
        .filter((f) => /^\d{4}-\d\d-\d\d\.db$/.test(f))
        .toSorted()
    : []

/** 그날 첫 사본을 남기고 최근 것만 둔다. 파일을 그냥 복사하면 WAL 에 있는 최근 내용이 빠진다 */
export function backup(db: Db, path: string, day = new Date().toLocaleDateString('sv')) {
  const file = join(folder(path), `${day}.db`)
  if (existsSync(file)) return
  mkdirSync(folder(path), { recursive: true })
  // 만들다 꺼져도 반쪽짜리가 사본으로 남지 않게 다 만든 뒤에 이름을 붙인다
  rmSync(`${file}.part`, { force: true })
  db.sql.prepare('VACUUM INTO ?').run(`${file}.part`)
  renameSync(`${file}.part`, file)
  for (const old of backups(path).slice(0, -BACKUPS)) rmSync(join(folder(path), old))
}

/** SQLITE_CORRUPT, SQLITE_NOTADB */
const isBroken = (e: unknown) => [11, 26].includes((e as { errcode: number }).errcode & 0xff)
function openChecked(path: string): Db | undefined {
  let db: Db | undefined
  try {
    db = openDb(path)
    if (db.sql.prepare('PRAGMA quick_check(1)').get()?.quick_check === 'ok') return db
  } catch (e) {
    if (!isBroken(e)) throw e
  }
  db?.close()
}

/** 상했으면 이름을 바꿔 치워 두고 성한 사본 가운데 가장 새로운 것으로 연다.
 *  from 은 그 사본의 날짜, 사본이 없어 빈 채로 열었으면 빈 글 */
export function openSafe(path: string): { db: Db; from?: string } {
  const good = openChecked(path)
  if (good) return { db: good }
  const stamp = Date.now()
  const away = (n: number) => {
    for (const end of ['-wal', '-shm', ''])
      if (existsSync(path + end)) renameSync(path + end, `${path}.broken-${stamp + n}${end}`)
  }
  away(0)
  for (const [n, file] of backups(path).toReversed().entries()) {
    copyFileSync(join(folder(path), file), path)
    const db = openChecked(path)
    if (db) return { db, from: file.slice(0, -3) }
    away(n + 1)
  }
  return { db: openDb(path), from: '' }
}
