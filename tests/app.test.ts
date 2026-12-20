// 데모 모드 바꾸기와 문제 기록
import { once } from 'node:events'
import { mkdtempSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { WebSocket } from 'ws'
import type { Alert, ServerMessage, Shared } from '../packages/shared/mixer.ts'
import { startApp } from '../apps/desktop/src/app.ts'
import { openDb, type Db } from '../apps/desktop/src/db/db.ts'
import { openLog, scrub } from '../apps/desktop/src/log.ts'
import { startSim, type Sim } from '../tools/x32-sim/sim.ts'

const VOCAL = '/ch/04/mix/fader'
let real: Sim
let db: Db
let dir: string
let app: Awaited<ReturnType<typeof startApp>>

async function join1() {
  const ws = new WebSocket(app.url.replace('http', 'ws'), { origin: app.url })
  const seen = { shared: {} as Shared, alerts: [] as Alert[], ready: false, main: 0 }
  const waiting = new Map<number, (m: { value?: unknown; error?: string }) => void>()
  let id = 0
  ws.on('message', (raw) => {
    const m: ServerMessage = JSON.parse(String(raw))
    if (m.t === 'shared') seen.shared = m.shared
    if (m.t === 'alerts') seen.alerts = m.alerts
    if (m.t === 'meters') seen.main = m.meters.main[0]
    if ((m.t === 'state' || m.t === 'delta') && m.status) seen.ready = m.status.phase === 'ready'
    if (m.t === 'reply') waiting.get(m.id)?.(m)
  })
  await once(ws, 'open')
  const call = (name: string, ...args: unknown[]) =>
    new Promise<{ value?: any; error?: string }>((done) => {
      waiting.set(++id, done)
      ws.send(JSON.stringify({ id, name, args }))
    })
  await vi.waitFor(() => expect(seen.ready).toBe(true), { timeout: 4000 })
  return { ws, seen, call }
}
/** 화면처럼 끊긴 뒤 같은 주소로 다시 붙는다 */
async function setDemo(from: Awaited<ReturnType<typeof join1>>, on: boolean) {
  const closed = once(from.ws, 'close')
  expect((await from.call('setDemo', on)).error).toBeUndefined()
  await closed
  return vi.waitFor(join1, { timeout: 8000, interval: 200 })
}

beforeEach(async () => {
  real = await startSim(0)
  db = openDb(':memory:')
  db.setSetting('mixerIp', '127.0.0.1')
  dir = mkdtempSync(join(tmpdir(), 'sorijigi-log-'))
  app = await startApp({
    db,
    uiDir: '.',
    port: 0,
    mixerPort: real.port,
    find: async () => [{ ip: '127.0.0.1', name: '', model: 'X32C', firmware: '4' }],
    secret: { seal: (t) => t, open: (t) => t },
    log: openLog(dir),
  })
})
afterEach(() => {
  app.close()
  real.close()
  db.close()
})

test('데모에서 한 일은 실제 믹서와 실제 이력에 남지 않고, AI 설정만 남는다', async () => {
  const before = await join1()
  expect((await before.call('setScene', 'clip')).error).toBeTruthy()
  const demo = await setDemo(before, true)
  expect(demo.seen.shared.demo).toBe('normal')
  expect((await demo.call('connect', '127.0.0.1')).error).toContain('데모')
  expect((await demo.call('change', [{ address: VOCAL, value: 3 }])).value.ok).toBe(true)
  expect((await demo.call('history')).value).toHaveLength(1)
  await demo.call('saveStrip', {
    id: 'ch/01',
    name: '데모',
    kind: '',
    grp: '',
    place: '',
    memo: '',
  })
  await demo.call('saveAiKey', 'gemini', 'test-key')

  await demo.call('setScene', 'feedback')
  await vi.waitFor(() => expect(demo.seen.alerts[0]?.kind).toBe('feedback'), { timeout: 5000 })
  // 메인을 끄면 레벨도 꺼진다
  await demo.call('change', [{ address: '/main/st/mix/on', value: false }], true)
  await vi.waitFor(() => expect(demo.seen.main).toBeLessThan(-80), { timeout: 2000 })

  const back = await setDemo(demo, false)
  expect(back.seen.shared).toMatchObject({ demo: null, strips: [], aiKeys: ['gemini'] })
  expect((await back.call('history')).value).toEqual([])
  expect(real.writes).toEqual([])
  expect(real.get(VOCAL)).toBeCloseTo(0, 1)
  expect((await back.call('change', [{ address: VOCAL, value: 2 }])).value.ok).toBe(true)
  expect(real.writes.length).toBeGreaterThan(0)
}, 20_000)

test('예배 모드에서는 데모를 켤 수 없다', async () => {
  const { call } = await join1()
  await call('setService', true)
  expect((await call('setDemo', true)).error).toContain('예배 모드')
})

test('기록 파일에 오류와 연결이 남고, 키와 PIN 은 남지 않는다', async () => {
  const { call } = await join1()
  await call('saveAiKey', 'claude', 'sk-secret-1234')
  await call('savePin', 'admin', '987654')
  await call('connect', '없는주소')
  await call('change', [{ address: VOCAL, value: 30 }])
  await call('change', [{ address: VOCAL, value: 2 }])
  await call('logError', '화면 오류')
  const text = (await call('exportLog')).value
  expect(text).not.toMatch(/sk-secret|987654/)
  const file = JSON.parse(text)
  expect(file.changes).toHaveLength(1)
  expect(file.mixer.values[VOCAL]).toBeCloseTo(2, 1)
  const kinds = file.log.map((l: { kind: string }) => l.kind)
  for (const k of ['mixer', 'call', 'error', 'refused', 'ui-error']) expect(kinds).toContain(k)
})

test('오래된 기록은 지우고 관계없는 파일은 두며, 깨진 줄이 있어도 읽는다', async () => {
  for (const f of ['2020-01-01.log', 'note.txt', '2999-01-01.log'])
    writeFileSync(join(dir, f), '{"a')
  const log = openLog(dir)
  log.add('시험')
  expect(readdirSync(dir)).not.toContain('2020-01-01.log')
  expect(readdirSync(dir)).toContain('note.txt')
  const { value } = await (await join1()).call('exportLog')
  expect(JSON.parse(value).log).toContain('{"a')
  expect(value).toContain('시험')
  expect(scrub('Incorrect API key: sk-proj-abcdefghijklmnopqrstuvwxyz')).not.toContain('abcdef')
})
