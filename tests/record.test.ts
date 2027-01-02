// record.ts 와 함께 세 프로그램에 똑같이 들어 있다.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test } from 'vitest'
import {
  chunks,
  openRecord,
  prune,
  readChunk,
  readSwitch,
  stateAt,
  writeSwitch,
} from '../apps/desktop/src/record.ts'

const START = new Date(2027, 0, 3, 10, 30).getTime()
const SECOND = 1000
const MINUTE = 60 * SECOND
let root: string
let folder: string
let clock: number
let errors: unknown[]

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'record-'))
  folder = join(root, 'logs', 'detail')
  clock = START
  errors = []
})
afterEach(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }))

const open = (at = folder) =>
  openRecord({
    folder: at,
    shared: root,
    app: '시험',
    version: '1.0.0',
    fail: (err) => errors.push(err),
    now: () => clock,
  })
const lines = () => chunks(folder).flatMap(readChunk)

test('2시간을 적고 아무 시각이나 골라 그때 값을 되살린다', async () => {
  const rec = open()
  const live: Record<string, unknown> = {}
  const truth = new Map<number, string>()
  for (let i = 0; i < 2 * 60 * 60 * 2; i++) {
    clock = START + i * 500
    const values: Record<string, unknown> = {
      [`ch/${i % 32}/fader`]: Math.round(Math.sin(i) * 1000) / 1000,
      scene: { id: Math.floor(i / 700), names: ['가', '나'] },
      guest: i % 900 < 450 ? '있음' : undefined,
    }
    rec.set(values)
    Object.assign(live, values)
    if (i % 97 === 0) truth.set(clock, JSON.stringify(live))
    if (i % 2) await rec.tick()
  }
  rec.close()
  expect(errors).toEqual([])
  expect(chunks(folder).length).toBe(120)
  for (const [at, want] of truth) expect(stateAt(folder, at)).toEqual(JSON.parse(want))
  expect(stateAt(folder, START - 1)).toBeUndefined()
  expect(stateAt(folder, clock + MINUTE)).toBeUndefined()
}, 60_000)

test('0.1초 안에서는 마지막 값만, 일은 순서대로 전부 적는다', () => {
  const rec = open()
  rec.set({ fader: 1 })
  rec.set({ fader: 2 })
  rec.add('button', { id: 'a' })
  rec.add('button', { id: 'b' })
  clock += 130
  rec.set({ fader: 2, same: 1 })
  clock += 100
  rec.set({ same: 1 })
  rec.close()
  expect(lines().slice(1)).toEqual([
    { t: START, e: 'button', d: { id: 'a' } },
    { t: START, e: 'button', d: { id: 'b' } },
    { t: START, s: { fader: 2 } },
    { t: START + 100, s: { same: 1 } },
    { t: START + 200, end: 'quit' },
  ])
})

test('갑자기 꺼져도 마지막 1분 앞까지 남고, 그 뒤는 모르는 때로 나온다', async () => {
  const rec = open()
  for (let i = 0; i <= 90; i++) {
    clock = START + i * SECOND
    rec.set({ n: i })
    await rec.tick()
  }
  // close 없이 끝났다
  expect(stateAt(folder, START + 59 * SECOND)).toEqual({ n: 59 })
  expect(stateAt(folder, START + 80 * SECOND)).toBeUndefined()
  clock = START + 10 * MINUTE
  const again = open()
  again.set({ n: 1000 })
  again.close()
  expect(stateAt(folder, START + 5 * MINUTE)).toBeUndefined()
  expect(stateAt(folder, clock)).toEqual({ n: 1000 })
  rec.close()
})

test('쓰다 만 파일은 읽히는 데까지, 깨진 파일은 그 1분만 잃는다', async () => {
  const rec = open()
  for (let i = 0; i < 180; i++) {
    clock = START + i * SECOND
    rec.set({ n: i, noise: Math.sin(i) })
    await rec.tick()
  }
  rec.close()
  const [first, second] = chunks(folder)
  const data = readFileSync(first)
  writeFileSync(first, data.subarray(0, data.length * 0.7))
  writeFileSync(second, 'gzip 이 아님')
  expect(stateAt(folder, START + 5 * SECOND)).toMatchObject({ n: 5 })
  expect(stateAt(folder, START + 90 * SECOND)).toBeUndefined()
  expect(stateAt(folder, START + 150 * SECOND)).toMatchObject({ n: 150 })
})

test('끄면 멈추고, 다시 켜면 꺼진 동안 바뀐 것까지 담아 이어 적는다', async () => {
  const rec = open()
  rec.set({ a: 1, b: 1 })
  await writeSwitch(root, false, '이음길')
  clock += 3 * SECOND
  await rec.tick()
  expect(rec.state()).toEqual({ on: false, error: '' })
  clock += 3 * SECOND
  rec.set({ a: 2 })
  rec.add('button')
  await writeSwitch(root, true, '소리지기')
  clock += 3 * SECOND
  await rec.tick()
  rec.close()
  expect(stateAt(folder, START + SECOND)).toEqual({ a: 1, b: 1 })
  expect(stateAt(folder, START + 6 * SECOND)).toBeUndefined()
  expect(stateAt(folder, clock)).toEqual({ a: 2, b: 1 })
  const all = lines()
  expect(all.find((l) => l.end === 'off')?.by).toBe('이음길')
  expect(all.find((l) => l.full?.why === 'on')?.full?.by).toBe('소리지기')
  expect(all.some((l) => l.e)).toBe(false)
})

test('스위치 파일이 없거나 깨졌으면 켜짐, 꺼 둔 것은 다시 켜도 그대로', async () => {
  expect(readSwitch(root).on).toBe(true)
  writeFileSync(join(root, 'log-collect.json'), '{"on":')
  expect(readSwitch(root).on).toBe(true)
  await writeSwitch(root, false, '관리자')
  const rec = open()
  rec.set({ a: 1 })
  expect(rec.state().on).toBe(false)
  rec.close()
  expect(chunks(folder)).toEqual([])
})

test('비밀값 이름이 붙은 글자는 적지 않고, AI 토큰 수 같은 숫자는 적는다', () => {
  const rec = open()
  rec.set({ 'settings/streamKey': 'abcd-1234', settings: { pinHash: 'ffee', pinEnabled: true } })
  rec.add('ai', { apiKey: 'sk-zzzz', inputTokens: 120 })
  rec.close()
  const text = JSON.stringify(lines())
  for (const secret of ['abcd-1234', 'ffee', 'sk-zzzz']) expect(text).not.toContain(secret)
  expect(text).toContain('"inputTokens":120')
  expect(text).toContain('"pinEnabled":true')
})

test('쓸 수 없거나 적을 수 없는 값이 와도 프로그램을 멈추지 않는다', async () => {
  const blocked = join(root, '파일')
  writeFileSync(blocked, '')
  const rec = open(blocked)
  const loop: Record<string, unknown> = {}
  loop.self = loop
  rec.set({ loop })
  rec.add('loop', loop)
  expect(errors.length).toBe(2)
  clock += MINUTE
  rec.set({ a: 1 })
  await rec.tick()
  expect(rec.state().error).not.toBe('')
  rec.close()
})

test('오래된 날과 넘치는 날을 지우고 오늘 것은 남긴다', async () => {
  const has = (day: string) => statSync(join(folder, day), { throwIfNoEntry: false }) !== undefined
  for (const day of ['2026-09-01', '2026-12-20', '2026-12-27', '2027-01-03']) {
    mkdirSync(join(folder, day), { recursive: true })
    writeFileSync(join(folder, day, '10-00-00.0.jsonl.gz'), Buffer.alloc(100))
  }
  await prune(folder, '2027-01-03')
  expect([has('2026-09-01'), has('2026-12-20')]).toEqual([false, true])
  await prune(folder, '2027-01-03', 250)
  expect([has('2026-12-20'), has('2026-12-27'), has('2027-01-03')]).toEqual([false, true, true])
  await prune(folder, '2027-01-03', 1)
  expect([has('2026-12-27'), has('2027-01-03')]).toEqual([false, true])
})
