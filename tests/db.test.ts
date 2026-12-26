import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { backup, openDb, openSafe } from '../apps/desktop/src/db/db.ts'

let dir: string
let path: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sorijigi-db-'))
  path = join(dir, 'sorijigi.db')
})
afterEach(() => rmSync(dir, { recursive: true }))

test('하루 한 번 사본을 남기고, 상하면 가장 새로운 성한 사본으로 연다', () => {
  let { db, from } = openSafe(path)
  expect(from).toBeUndefined()
  for (const day of ['2026-12-20', '2026-12-21', '2026-12-22', '2026-12-23', '2026-12-24']) {
    db.setSetting('day', day)
    backup(db, path, day)
  }
  db.setSetting('day', '나중')
  backup(db, path, '2026-12-24') // 그날 것이 있으면 그대로 둔다
  expect(readdirSync(join(dir, 'backup'))).toHaveLength(4)
  db.close()

  for (const end of ['', '-wal', '-shm']) writeFileSync(path + end, '깨진 파일'.repeat(500))
  writeFileSync(join(dir, 'backup', '2026-12-24.db'), '깨진 사본'.repeat(500))
  ;({ db, from } = openSafe(path))
  expect(from).toBe('2026-12-23')
  expect(db.getSetting('day')).toBe('2026-12-23')
  db.close()
  // 상한 파일은 지우지 않고 이름만 바꿔 둔다
  expect(readdirSync(dir).filter((f) => f.includes('broken')).length).toBeGreaterThanOrEqual(1)

  rmSync(join(dir, 'backup'), { recursive: true })
  writeFileSync(path, '깨진 파일'.repeat(500))
  ;({ db, from } = openSafe(path))
  expect(from).toBe('')
  expect(db.getSetting('day')).toBeUndefined()
  db.close()
})

test('상한 것이 아닌 다른 오류에는 파일을 건드리지 않는다', () => {
  expect(() => openSafe(join(dir, '없는 폴더', 'x.db'))).toThrow()
  openDb(path).close()
  expect(readdirSync(dir)).toEqual(['sorijigi.db'])
})
