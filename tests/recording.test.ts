// 상세 기록: 기록 파일만으로 그때의 믹서와 프로그램 상태를 되살리고, 비밀값이 없으며, 믹서에 아무것도 보내지 않는다.
import { once } from 'node:events'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { WebSocket } from 'ws'
import type { IeumStatus } from '../packages/shared/ieum.ts'
import type {
  ServerMessage,
  Shared,
  SupportState,
  Value,
  Values,
} from '../packages/shared/mixer.ts'
import { startApp } from '../apps/desktop/src/app.ts'
import { openDb, type Db } from '../apps/desktop/src/db/db.ts'
import { NO_LOG } from '../apps/desktop/src/log.ts'
import { LEAVES, looksSame } from '../apps/desktop/src/mixer/params.ts'
import {
  chunks,
  openRecord,
  readChunk,
  stateAt,
  writeSwitch,
  type Recorder,
} from '../apps/desktop/src/record.ts'
import { logTo } from '../apps/desktop/src/state/recording.ts'
import { startSim, type Sim } from '../tools/x32-sim/sim.ts'
import { startFakeAi } from './fake-ai.ts'

const FADER = '/ch/04/mix/fader'
const MINUTE = 60_000
const PIN = '135790'
const API_KEY = 'AIza-not-a-real-key'
const SLOT_MS = 100

let root: string
let folder: string
let sim: Sim
let db: Db
let ai: Awaited<ReturnType<typeof startFakeAi>>
let clock: { skew: number; stopped?: number }
let record: Recorder
let app: Awaited<ReturnType<typeof startApp>>
const errors: unknown[] = []

/** 기록의 시계만 앞으로 돌려 몇 시간을 몇 초에 시험한다 */
function newRecord() {
  const mine = { skew: clock?.skew ?? 0 } as typeof clock
  clock = mine
  return openRecord({
    folder,
    shared: root,
    app: '소리지기',
    version: '9.9.9',
    fail: (e) => errors.push(e),
    now: () => mine.stopped ?? Date.now() + mine.skew,
  })
}
const now = () => Date.now() + clock.skew
async function pass(ms: number) {
  clock.skew += ms
  await record.tick()
}
const open = () =>
  startApp({
    db,
    uiDir: '.',
    port: 0,
    mixerPort: sim.port,
    remotePort: 0,
    remoteHost: '127.0.0.1',
    find: async () => [],
    secret: { seal: (t) => t, open: (t) => t },
    openTunnel: async (port) => ({ url: `http://127.0.0.1:${port}`, close() {} }),
    ieum: { folder: join(root, 'links'), exe: '' },
    aiURL: ai.url,
    log: logTo(NO_LOG, record),
    record,
    switchRecord: (on, by) => writeSwitch(root, on, by),
  })
async function join1(url = app.url) {
  const ws = new WebSocket(url.replace('http', 'ws'), { origin: url })
  const seen = {
    values: {} as Values,
    ready: false,
    shared: {} as Shared,
    support: null as SupportState | null,
    remote: '',
    answers: 0,
  }
  const waiting = new Map<number, (m: { value?: unknown; error?: string }) => void>()
  let id = 0
  ws.on('message', (raw) => {
    const m: ServerMessage = JSON.parse(String(raw))
    if (m.t === 'state' || m.t === 'delta') {
      Object.assign(seen.values, m.values)
      if (m.status) seen.ready = m.status.phase === 'ready'
    }
    if (m.t === 'shared') seen.shared = m.shared
    if (m.t === 'support') seen.support = m.support
    if (m.t === 'remote') seen.remote = m.remote.on ? 'on' : 'off'
    if (m.t === 'chat') seen.answers = m.chat.items.filter((i) => i.role === 'ai').length
    if (m.t === 'reply') waiting.get(m.id)?.(m)
  })
  await once(ws, 'open')
  const call = (name: string, ...args: unknown[]) =>
    new Promise<{ value?: any; error?: string }>((done) => {
      waiting.set(++id, done)
      ws.send(JSON.stringify({ id, name, args }))
    })
  return { ws, seen, call }
}
async function pc() {
  const me = await join1()
  await vi.waitFor(() => expect(me.seen.ready).toBe(true), { timeout: 8000 })
  return me
}
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
const mixer = (state?: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(state ?? {}).filter(([k]) => k.startsWith('/')))
const lines = () => chunks(folder).flatMap(readChunk)
const card = () => JSON.parse(readFileSync(join(root, 'links', 'sorijigi.json'), 'utf8'))
const ieum = (path: string, body?: unknown) =>
  fetch(`${card().url}/ieum/v1/${path}`, {
    headers: { authorization: `Bearer ${card().token}` },
    ...(body !== undefined && { method: 'POST', body: JSON.stringify(body) }),
  })

beforeEach(async () => {
  errors.length = 0
  root = mkdtempSync(join(tmpdir(), 'sorijigi-record-'))
  folder = join(root, 'logs', 'detail')
  sim = await startSim(0)
  ai = await startFakeAi(() => ({ text: '괜찮습니다.' }))
  db = openDb(':memory:')
  db.setSetting('mixerIp', '127.0.0.1')
  record = newRecord()
  app = await open()
})
afterEach(() => {
  app.close()
  record.close()
  sim.close()
  ai.close()
  db.close()
  rmSync(root, { recursive: true, force: true, maxRetries: 3 })
})

test('아무 시각이나 골라 가상 믹서의 전체 값을 되살리고, 갑자기 꺼진 날도 그 앞까지 된다', async () => {
  let me = await pc()
  const truth: { at: number; sim: [string, Value][]; app: Values; viewOnly: boolean }[] = []
  const look = async () => {
    await vi.waitFor(() => {
      expect(me.seen.ready).toBe(true)
      for (const a of LEAVES.keys()) if (!looksSame(a, sim.get(a), me.seen.values[a])) throw a
    }, 8000)
    await wait(SLOT_MS) // 같은 0.1초 안의 일은 한 시각으로 적힌다
    truth.push({
      at: now(),
      sim: [...LEAVES.keys()].map((a) => [a, sim.get(a)]),
      app: { ...me.seen.values },
      viewOnly: me.seen.shared.viewOnly,
    })
    await wait(SLOT_MS)
  }
  const work = async (n: number) => {
    // 믹서 앞에서 만진 것, 앱에서 바꾼 것, 씬을 부른 것이 모두 남아야 한다
    sim.set(`/ch/0${n}/mix/fader`, -n)
    sim.set(`/ch/0${n}/config/name`, `이름 ${n}`)
    await look()
    expect(
      (await me.call('change', [{ address: '/bus/03/mix/on', value: n % 2 > 0 }], true)).error,
    ).toBeUndefined()
    await look()
    sim.load([[FADER, -10 * n] as [string, Value]])
    await me.call('setViewOnly', n % 2 > 0)
    await look()
    await me.call('setViewOnly', false)
  }
  await work(1)
  await pass(MINUTE)
  await work(2)
  await pass(MINUTE)
  const lost = now()
  await look()
  const crashed = truth.pop()!

  // close 없이 끝났다: 그 기록은 시계가 멈춰 더 저장하지 못한다
  clock.stopped = now()
  app.close()
  clock.skew += 10 * MINUTE
  const back = now()
  record = newRecord()
  app = await open()
  me = await pc()
  await work(3)
  record.close()

  expect(errors).toEqual([])
  for (const t of truth) {
    const then = stateAt(folder, t.at)
    expect(mixer(then)).toEqual(t.app)
    expect(Object.keys(mixer(then))).toHaveLength(LEAVES.size)
    for (const [a, v] of t.sim) if (!looksSame(a, v, then![a] as Value)) throw new Error(a)
    expect(then!['shared/viewOnly']).toBe(t.viewOnly)
    expect(then!.status).toMatchObject({ phase: 'ready', model: 'X32C' })
  }
  expect(crashed.at).toBeGreaterThan(lost)
  expect(stateAt(folder, crashed.at)).toBeUndefined()
  expect(stateAt(folder, back - MINUTE)).toBeUndefined()
}, 60_000)

test('소리 크기는 초당 10번쯤 적고, 믹서에는 시킨 것 말고 아무것도 보내지 않는다', async () => {
  const me = await pc()
  const from = now()
  sim.scene = 'dead'
  await wait(2000)
  const quiet = now()
  expect(sim.writes).toEqual([])
  await me.call('change', [{ address: '/ch/02/mix/fader', value: -6 }])
  const sent = [...sim.writes]
  expect(new Set(sent)).toEqual(new Set(['/ch/02/mix/fader']))
  record.close()
  const rows = lines()
  for (const [name, size] of [
    ['meter/ch', 32],
    ['meter/out', 25],
    ['meter/rta', 100],
  ] as const) {
    const all = rows.filter((l) => l.t >= from && l.t < quiet && l.s?.[name])
    expect(all.length).toBeGreaterThanOrEqual(15)
    expect(all.length).toBeLessThanOrEqual(21)
    expect(all.at(-1)!.s![name]).toHaveLength(size)
  }
  const then = stateAt(folder, quiet)! as Record<string, number[]>
  expect(then['meter/ch'][0]).toBe(-90)
  expect(then['meter/ch'][1]).toBeGreaterThan(-30)
  expect(then['meter/chCut']).toHaveLength(64)
  expect(then['meter/outCut']).toHaveLength(24)
  // 천천히 옮기는 중간값까지 보낸 순서대로
  const wrote = rows.filter((l) => l.e === 'sent').map((l) => (l.d as { address: string }).address)
  expect(wrote).toEqual(sent)
  const calls = rows.filter((l) => l.e === 'call').map((l) => l.d)
  expect(calls).toContainEqual(
    expect.objectContaining({ name: 'change', who: '방송실 PC', role: 'admin' }),
  )
  expect(rows.find((l) => l.e === 'change')?.d).toMatchObject({ who: '방송실 PC', result: 'ok' })
})

test('비밀값은 하나도 적지 않고, 적는 값은 모두 docs/RECORD.md 에 있다', async () => {
  const me = await pc()
  const ok = async (name: string, ...args: unknown[]) => {
    const r = await me.call(name, ...args)
    expect(r.error, name).toBeUndefined()
    return r.value
  }
  await ok('savePin', 'admin', PIN)
  await ok('saveAiKey', 'gemini', API_KEY)
  const slot = { provider: 'gemini', model: 'gemini-x', price: [0, 0] }
  const settings = { precise: null, backups: [], monthlyLimit: 1, hideNames: false, note: '' }
  await ok('saveAi', { ...settings, fast: slot })
  await ok('ask', '소리가 어때?', false)
  await vi.waitFor(() => expect(me.seen.answers).toBe(1), 5000)
  await ok('savePreset', '주일', 'all')
  await ok('saveBase')
  await ok('takeSnapshot', '시험')
  await ok('setRemote', true)
  const urls = await vi.waitFor(() => {
    expect(me.seen.remote).toBe('on')
    return app.remoteURL()!
  })
  const tablet = await join1(urls)
  expect((await tablet.call('login', '태블릿', '999999')).error).toContain('맞지 않습니다')
  const token = (await tablet.call('login', '태블릿', PIN)).value
  expect(token.length).toBeGreaterThan(20)
  expect((await (await join1(urls)).call('resume', token)).value).toBe(true)
  await ok('startSupport', '안 들려요', false)
  await vi.waitFor(() => expect(me.seen.support?.stage).toBe('on'))
  const [url, key] = me.seen.support!.url.split('/#')
  const tool = (auth: string) =>
    fetch(`${url}/support`, {
      method: 'POST',
      headers: { authorization: `Bearer ${auth}` },
      body: JSON.stringify({ tool: 'get_overview' }),
    })
  expect((await tool(key)).status).toBe(200)
  const by = { name: '관리자', role: 'admin', how: 'button' }
  expect((await ieum('run', { action: 'service.on', params: {}, by })).status).toBe(200)
  const passes = { ieum: card().token, key, token, PIN, API_KEY, wrong: '999999' }
  await wait(5500) // 목록은 5초마다 본다
  const hashes = ['pins', 'sessions'].map((k) => db.getSetting(k)!)
  record.close()

  const rows = lines()
  const text = JSON.stringify(rows)
  for (const [what, secret] of Object.entries(passes)) expect(text, what).not.toContain(secret)
  for (const hash of hashes)
    for (const part of hash.match(/[0-9a-f]{32,}/g)!) expect(text).not.toContain(part)

  const kinds = new Set(rows.flatMap((l) => l.e ?? []))
  for (const kind of [
    'call',
    'reply',
    'ai-ask',
    'ai-answer',
    'support-ask',
    'ieum',
    'presets',
    'log/mixer',
  ])
    expect(kinds).toContain(kind)
  const saved = rows.find((l) => l.e === 'presets' && (l.d as unknown[]).length)
  expect((saved!.d as { name: string }[])[0].name).toBe('주일')
  expect(rows.find((l) => l.e === 'ai-answer')!.d).toMatchObject({ text: '괜찮습니다.' })

  const doc = readFileSync('docs/RECORD.md', 'utf8')
  const names = new Set(rows.flatMap((l) => Object.keys(l.s ?? {})))
  for (const name of [...names, ...kinds]) {
    if (/^(\/|other\/|log\/|chat\/\d)/.test(name)) continue
    const short = name.replace(/^(shared|saved)\//, '')
    expect(doc.includes(`\`${name}\``) || doc.includes(`\`${short}\``), name).toBe(true)
  }
}, 30_000)

test('설정에서 끄고 켜며, 이음길에 상태를 알리고, 끈 동안 바뀐 것까지 이어 적는다', async () => {
  const me = await pc()
  const metric = async () =>
    ((await (await ieum('status')).json()) as IeumStatus).metrics.find((m) => m.id === 'record')
  expect(await metric()).toEqual({ id: 'record', label: '로그 수집', value: '기록 중' })
  expect((await me.call('setRecording', false)).error).toBeUndefined()
  await vi.waitFor(() => expect(me.seen.shared.record).toBe('off'), 6000)
  expect((await metric())?.value).toBe('꺼짐')
  await wait(SLOT_MS) // 끈 때와 같은 0.1초 안이면 아직 적힌 때다
  const off = now()
  sim.set(FADER, -30)
  await vi.waitFor(() => expect(me.seen.values[FADER]).toBeCloseTo(-30, 1))
  await me.call('setRecording', true)
  await vi.waitFor(() => expect(me.seen.shared.record).toBe('on'), 6000)
  await wait(SLOT_MS)
  const on = now()
  record.close()
  expect(stateAt(folder, off)).toBeUndefined()
  expect(stateAt(folder, on)![FADER]).toBeCloseTo(-30, 1)
  const ends = lines().filter((l) => l.end === 'off')
  expect(ends.map((l) => l.by)).toEqual(['소리지기 · 방송실 PC'])
}, 20_000)

test('데모로 바꾸면 표시가 남고, 실제로 돌아오면 데모의 값이 남아 있지 않는다', async () => {
  const me = await pc()
  sim.set(FADER, -22)
  await vi.waitFor(() => expect(me.seen.values[FADER]).toBeCloseTo(-22, 1))
  await me.call('setDemo', true)
  await once(me.ws, 'close')
  const demo = await vi.waitFor(pc, { timeout: 8000, interval: 200 })
  await wait(SLOT_MS)
  const inDemo = now()
  await wait(SLOT_MS)
  sim.close() // 돌아와도 실제 믹서가 꺼져 있다
  await demo.call('setDemo', false)
  await once(demo.ws, 'close')
  await vi.waitFor(() => join1(), { timeout: 8000, interval: 200 })
  await wait(1500) // 앞 서버에서 늦게 끝난 일이 섞이지 않는지
  const after = now()
  sim = await startSim(0)
  record.close()
  const then = stateAt(folder, inDemo)!
  expect(then['shared/demo']).toBe('normal')
  expect(then[FADER]).toBeCloseTo(0, 1)
  const now2 = stateAt(folder, after)!
  expect(now2['shared/demo']).toBe(null)
  expect(mixer(now2)).toEqual({})
  expect(Object.keys(now2).filter((k) => k.startsWith('meter/'))).toEqual([])
}, 30_000)
