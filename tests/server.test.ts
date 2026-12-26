import { once } from 'node:events'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, win32 } from 'node:path'
import { afterEach, beforeEach, expect, onTestFinished, test, vi } from 'vitest'
import { WebSocket } from 'ws'
import { slotId } from '../packages/shared/mixer.ts'
import type { MixerInfo, MixerStatus, ServerMessage, Values } from '../packages/shared/mixer.ts'
import { openDb, type Db } from '../apps/desktop/src/db/db.ts'
import { startServer, uiFile } from '../apps/desktop/src/server/server.ts'
import { startSim, type Sim } from '../tools/x32-sim/sim.ts'

let sim: Sim
let db: Db
let dir: string
let server: Awaited<ReturnType<typeof startServer>>
beforeEach(async () => {
  sim = await startSim(0)
  db = openDb(':memory:')
  dir = mkdtempSync(join(tmpdir(), 'sorijigi-'))
  writeFileSync(join(dir, 'index.html'), '<p>화면</p>')
})
afterEach(() => {
  server.close()
  sim.close()
  db.close()
})
const start = async (mixers: MixerInfo[] = []) =>
  (server = await startServer({
    db,
    uiDir: join(dir),
    port: 0,
    mixerPort: sim.port,
    find: async () => mixers,
    secret: { seal: (t) => t, open: (t) => t },
  }))

async function join1() {
  const ws = new WebSocket(server.url.replace('http', 'ws'), { origin: server.url })
  const seen = { values: {} as Values, status: null as MixerStatus | null }
  const waiting = new Map<number, (m: { value?: unknown; error?: string }) => void>()
  let id = 0
  ws.on('message', (raw) => {
    const m: ServerMessage = JSON.parse(String(raw))
    if (m.t === 'state') Object.assign(seen, { values: m.values, status: m.status })
    if (m.t === 'delta') {
      Object.assign(seen.values, m.values)
      seen.status = m.status ?? seen.status
    }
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
const ready = (seen: { status: MixerStatus | null }) =>
  vi.waitFor(() => expect(seen.status?.phase).toBe('ready'), { timeout: 4000 })

test('처음 켰을 때 믹서가 한 대만 보이면 저절로 붙고 주소를 기억한다', async () => {
  await start([{ ip: '127.0.0.1', name: 'a', model: 'X32C', firmware: '4' }])
  const { seen } = await join1()
  await ready(seen)
  expect(seen.values['/ch/01/config/name']).toBe('설교')
  expect(db.getSetting('mixerIp')).toBe('127.0.0.1')
  sim.set('/ch/01/mix/fader', -20)
  await vi.waitFor(() => expect(seen.values['/ch/01/mix/fader']).toBeCloseTo(-20, 1))
  // 늦게 들어온 화면도 전체 상태를 받는다
  const late = await join1()
  await ready(late.seen)
  expect(late.seen.values['/ch/01/mix/fader']).toBeCloseTo(-20, 1)
  expect(sim.writes).toEqual([])
})

test('믹서가 여러 대 보이면 저절로 붙지 않고 고르기를 기다린다', async () => {
  const one = { ip: '127.0.0.1', name: 'a', model: 'X32C', firmware: '4' }
  await start([one, { ...one, ip: '127.0.0.2', name: 'b' }])
  const { seen, call } = await join1()
  expect((await call('search')).value).toHaveLength(2)
  await new Promise((r) => setTimeout(r, 300))
  expect(seen.status).toBeNull()
  expect(db.getSetting('mixerIp')).toBeFalsy()
})

test('주소를 직접 넣어 연결하고, 잘못된 주소는 알려 준다', async () => {
  await start()
  const { ws, seen, call } = await join1()
  ws.send('깨진 글')
  ws.send('null')
  expect((await call('connect', '믹서')).error).toContain('숫자로')
  expect((await call('constructor')).error).toBeTruthy()
  await call('connect', '127.0.0.1')
  await ready(seen)
})

test('화면에서 바꾸고 되돌리며, 보호한 채널 표시가 저장된다', async () => {
  db.setSetting('mixerIp', '127.0.0.1')
  await start()
  const { seen, call } = await join1()
  await ready(seen)
  const address = '/ch/03/mix/fader'
  const { value } = await call('change', [{ address, value: 3 }])
  expect(value.ok).toBe(true)
  await vi.waitFor(() => expect(seen.values[address]).toBeCloseTo(3, 1))
  expect((await call('change', [{ address, value: 30 }])).value.ok).toBe(false)
  expect((await call('change', null)).error).toBeTruthy()
  expect((await call('undo', value.entry.id)).value.ok).toBe(true)
  expect(sim.get(address)).toBeCloseTo(0, 1)
  expect((await call('snapshots')).value[0].reason).toBe('앱을 시작할 때')
})

test('설정 내보내기·가져오기: 잘못된 파일이면 아무것도 바꾸지 않는다', async () => {
  await start()
  const { call } = await join1()
  const strip = { id: 'ch/01', name: '담임목사', kind: '설교', grp: '', place: '', memo: '' }
  await call('saveStrip', { ...strip, protected: true })
  expect((await call('saveStrip', { ...strip, id: 'ch/99' })).error).toBeTruthy()
  const saved = (await call('exportAll')).value
  expect(saved).toContain('담임목사')
  const bad = JSON.parse(saved)
  bad.strips.push({ id: '없음' })
  for (const file of ['', '{}', JSON.stringify(bad)])
    expect((await call('importAll', file)).error).toBeTruthy()
  expect((await call('exportAll')).value).toBe(saved)
  const other = JSON.parse(saved)
  other.limits.fader = [4, 2]
  other.strips = []
  expect((await call('importAll', JSON.stringify(other))).error).toBeUndefined()
  expect(JSON.parse((await call('exportAll')).value)).toEqual(other)
  // 한도가 없는 파일은 지금 한도를 그대로 둔다
  const map = JSON.stringify({ app: 'sorijigi', strips: [{ ...strip, protected: false }] })
  expect((await call('importAll', map)).error).toBeUndefined()
  const after = JSON.parse((await call('exportAll')).value)
  expect(after.limits.fader).toEqual([4, 2])
  expect(after.strips).toHaveLength(1)
  // 장비만 든 파일은 채널 맵을 그대로 둔다
  const church = { gear: '앰프 따로', symptoms: [{ say: '조용해요', todo: '전원 확인' }] }
  const only = JSON.stringify({ app: 'sorijigi', church })
  expect((await call('importAll', only)).error).toBeUndefined()
  const now = JSON.parse((await call('exportAll')).value)
  expect(now).toEqual({ ...after, church })
  other.limits.fader = [99, 2]
  expect((await call('saveLimits', other.limits)).error).toContain('20 dB')
  other.limits.fader = [2, 4]
  expect((await call('saveLimits', other.limits)).error).toContain('클 수 없습니다')
})

test('보기만은 껐다 켜도 이어지고 화면의 변경을 막는다', async () => {
  db.setSetting('mixerIp', '127.0.0.1')
  await start()
  await (await join1()).call('setViewOnly', true)
  server.close()
  await start()
  const { seen, call } = await join1()
  await ready(seen)
  const mute = [{ address: '/ch/03/mix/on', value: false }]
  expect((await call('change', mute)).value).toMatchObject({ ok: false, need: 'no' })
  expect(sim.writes).toEqual([])
  await call('setViewOnly', false)
  expect((await call('change', mute)).value.ok).toBe(true)
})

test('다른 웹사이트에서는 붙을 수 없고, 화면 폴더 밖의 파일은 내주지 않는다', async () => {
  await start()
  const bad = new WebSocket(server.url.replace('http', 'ws'), { origin: 'https://example.com' })
  const [err] = await once(bad, 'error')
  expect(String(err)).toContain('401')
  const blank = new WebSocket(server.url.replace('http', 'ws'))
  expect(String((await once(blank, 'error'))[0])).toContain('401')
  const page = await fetch(server.url)
  expect(await page.text()).toContain('화면')
  // 새 버전의 화면이 바로 보여야 하고, 이름에 해시가 든 파일은 다시 받지 않아도 된다
  expect(page.headers.get('cache-control')).toBe('no-cache')
  mkdirSync(join(dir, 'assets'))
  writeFileSync(join(dir, 'assets', 'index-abc.js'), '1')
  const asset = await fetch(`${server.url}/assets/index-abc.js`)
  expect(asset.headers.get('cache-control')).toContain('immutable')
  writeFileSync(join(dir, '..', 'sorijigi-secret.txt'), 'x')
  for (const p of ['/..%2fsorijigi-secret.txt', '/..%5csorijigi-secret.txt', '/%00', '/없음'])
    expect((await fetch(server.url + p)).status, p).toBe(404)
})

test('화면 파일은 화면 폴더 안에서만 찾는다', () => {
  const ui = 'C:\\앱\\out\\renderer'
  expect(uiFile(ui, '/', win32)).toBe(`${ui}\\index.html`)
  expect(uiFile(ui, '/assets/a.js?v=1', win32)).toBe(`${ui}\\assets\\a.js`)
  for (const bad of ['/..%5c..%5cx', '/%5c..%5c..%5cx', '/a/..%5c..%5cx', '/..%2f..%2fx'])
    expect(uiFile(ui, bad, win32)).toBeUndefined()
})

test('점검이 보는 묶음을 못 읽었으면 점검이 완전하지 않다고 알린다', async () => {
  db.setSetting('mixerIp', '127.0.0.1')
  let lost = 'mtx/06/grp'
  sim.drop = (address, [node]) => address === '/node' && node === lost
  await start()
  const { seen, call } = await join1()
  await vi.waitFor(() => expect(seen.status?.phase).toBe('ready'), { timeout: 8000 })
  expect(seen.status!.missing).toEqual([lost])
  expect((await call('precheck')).value.findings).toEqual([])
  lost = 'config/mute'
  await call('connect', '127.0.0.1')
  await vi.waitFor(() => expect(seen.status!.missing).toEqual([lost]), { timeout: 8000 })
  await vi.waitFor(() => expect(seen.status?.phase).toBe('ready'), { timeout: 8000 })
  expect((await call('precheck')).value.findings).toMatchObject([
    { bad: true, text: expect.stringContaining('완전하지 않습니다') },
  ])
}, 20_000)

test('예배 전 점검은 저장한 기준과 견주고 믹서에 쓰지 않는다', async () => {
  db.setSetting('mixerIp', '127.0.0.1')
  await start()
  const { seen, call } = await join1()
  await ready(seen)
  expect((await call('precheck')).value).toEqual({
    scene: '00 가상 믹서',
    slot: '',
    own: false,
    baseAt: null,
    gainsOnly: false,
    findings: [],
  })
  await call('saveBase')
  sim.set('/ch/03/mix/fader', -20)
  sim.set('/headamp/000/gain', 40)
  await vi.waitFor(() => expect(seen.values['/headamp/000/gain']).toBeCloseTo(40, 1))
  const { value } = await call('precheck')
  expect(value.baseAt).toBeGreaterThan(0)
  expect(value.gainsOnly).toBe(false)
  expect(value.findings).toHaveLength(2)
  // v0.13 까지 저장한 기준에는 게인만 있다
  const gains = { '/headamp/000/gain': 20 }
  db.setSetting('gainBase', JSON.stringify({ at: 1, gains }))
  const old = (await call('precheck')).value
  expect(old).toMatchObject({ baseAt: 1, gainsOnly: true })
  expect(old.findings).toHaveLength(1)
  expect(sim.writes).toEqual([])
})

test('점검 기준: 예배마다 따로 저장하고, 없는 예배는 공통 기준과 견준다', async () => {
  // 주일 1부 전. 시계만 바꾸고 타이머는 그대로 둔다
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 11, 27, 8, 30) })
  onTestFinished(() => void vi.useRealTimers())
  db.setSetting('mixerIp', '127.0.0.1')
  await start()
  const { seen, call } = await join1()
  await ready(seen)
  const slots = [
    { day: 0, start: '09:00', end: '10:30', name: '1부' },
    { day: 0, start: '11:00', end: '12:30', name: '2부' },
  ]
  expect((await call('saveSlots', slots)).error).toBeUndefined()
  const [first, second] = slots.map(slotId)
  const on = async (ch: string, value: boolean) => {
    sim.set(`/ch/${ch}/mix/on`, value)
    await vi.waitFor(() => expect(seen.values[`/ch/${ch}/mix/on`]).toBe(value))
  }
  await call('saveBase') // 공통: 3번과 4번 모두 켜짐
  await on('04', false)
  await call('saveBase', first) // 1부: 4번 끔
  const texts = async (slot?: string) => {
    const { value } = await call('precheck', ...(slot === undefined ? [] : [slot]))
    return { ...value, bad: value.findings.filter((f: any) => f.bad).map((f: any) => f.text) }
  }
  // 고르지 않으면 다음 예배인 1부
  expect(await texts()).toMatchObject({ slot: '1부(일 09:00)', own: true, bad: [] })
  // 2부는 따로 없어 공통과, 공통을 고르면 공통과 견준다
  const off = [expect.stringContaining('꺼진 것: 채널 4')]
  expect(await texts(second)).toMatchObject({ slot: '2부(일 11:00)', own: false, bad: off })
  expect(await texts('')).toMatchObject({ slot: '', own: false, bad: off })
  // 2부를 저장해도 1부의 기준은 그대로다
  await on('04', true)
  await on('03', false)
  await call('saveBase', second)
  expect(await texts(second)).toMatchObject({ own: true, bad: [] })
  expect((await texts(first)).bad).toHaveLength(2)
  vi.setSystemTime(new Date(2026, 11, 27, 10, 40))
  expect(await texts()).toMatchObject({ slot: '2부(일 11:00)', own: true, bad: [] })
  expect((await call('saveBase', '0 07:00')).error).toContain('시간표에 없는')
  expect(sim.writes).toEqual([])
})
