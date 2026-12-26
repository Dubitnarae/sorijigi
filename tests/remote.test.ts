import { once } from 'node:events'
import { request } from 'node:http'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { WebSocket } from 'ws'
import { DEFAULT_LIMITS } from '../packages/shared/mixer.ts'
import type {
  Me,
  MixerStatus,
  Noted,
  RemoteState,
  Report,
  ServerMessage,
  Shared,
  Values,
} from '../packages/shared/mixer.ts'
import { openDb, type Db } from '../apps/desktop/src/db/db.ts'
import { isLan } from '../apps/desktop/src/server/access.ts'
import { startServer } from '../apps/desktop/src/server/server.ts'
import { startSim, type Sim } from '../tools/x32-sim/sim.ts'

const ADMIN = '135790'
const HELPER = '2468'
const REPORTER = '1111'
const FADER = '/ch/04/mix/fader'

let sim: Sim
let db: Db
let server: Awaited<ReturnType<typeof startServer>>
const start = async () =>
  (server = await startServer({
    db,
    uiDir: '.',
    port: 0,
    mixerPort: sim.port,
    remotePort: 0,
    remoteHost: '127.0.0.1',
    find: async () => [],
    secret: { seal: (t) => t, open: (t) => t },
    version: '1.2.3',
  }))

async function open(url: string) {
  const ws = new WebSocket(url.replace('http', 'ws'), { origin: url })
  const seen = {
    kinds: new Set<string>(),
    values: {} as Values,
    status: null as MixerStatus | null,
    me: undefined as Me | undefined,
    versions: [] as string[],
    held: {} as Record<string, string>,
    reports: [] as Report[],
    noted: undefined as Noted | null | undefined,
    shared: undefined as Shared | undefined,
    remote: undefined as RemoteState | undefined,
    closed: 0,
    beat: 0,
  }
  const waiting = new Map<number, (m: { value?: unknown; error?: string }) => void>()
  let id = 0
  ws.on('close', (code) => (seen.closed = code))
  ws.on('message', (raw) => {
    const m: ServerMessage = JSON.parse(String(raw))
    seen.kinds.add(m.t)
    if (m.t === 'state') Object.assign(seen, { values: m.values, status: m.status })
    if (m.t === 'delta') {
      Object.assign(seen.values, m.values)
      seen.status = m.status ?? seen.status
    }
    if (m.t === 'me') seen.me = m.me
    if (m.t === 'me' || m.t === 'login') seen.versions.push(m.version)
    if (m.t === 'held') seen.held[m.address] = m.name
    if (m.t === 'shared') seen.shared = m.shared
    if (m.t === 'reports') seen.reports = m.reports
    if (m.t === 'noted') seen.noted = m.noted
    if (m.t === 'remote') seen.remote = m.remote
    if (m.t === 'beat') seen.beat = m.n
    if (m.t === 'reply') waiting.get(m.id)?.(m)
  })
  await once(ws, 'open')
  const raw = (msg: object) =>
    new Promise<{ value?: any; error?: string }>((done) => {
      waiting.set(++id, done)
      ws.send(JSON.stringify({ id, ...msg }))
    })
  const call = (name: string, ...args: unknown[]) => raw({ name, args })
  return { ws, seen, call, raw }
}
const tablet = async (name: string, pin: string) => {
  const t = await open(server.remoteURL()!)
  const { value, error } = await t.call('login', name, pin)
  expect(error).toBeUndefined()
  return { ...t, token: value as string }
}
let pc: Awaited<ReturnType<typeof open>>
const boot = async () => {
  await start()
  pc = await open(server.url)
  await vi.waitFor(() => expect(pc.seen.status?.phase).toBe('ready'), { timeout: 4000 })
}

beforeEach(async () => {
  sim = await startSim(0)
  db = openDb(':memory:')
  db.setSetting('mixerIp', '127.0.0.1')
  await boot()
  for (const [role, pin] of [
    ['admin', ADMIN],
    ['volunteer', HELPER],
    ['reporter', REPORTER],
  ])
    expect((await pc.call('savePin', role, pin)).error).toBeUndefined()
  expect((await pc.call('setRemote', true)).error).toBeUndefined()
})
afterEach(() => {
  vi.useRealTimers()
  server.close()
  sim.close()
  db.close()
})

test('태블릿 2대와 PC가 같이 움직여도 모두 같은 값을 보고 믹서와도 같다', async () => {
  const a = await tablet('앞 태블릿', HELPER)
  const b = await tablet('뒤 태블릿', HELPER)
  const all = [pc, a, b]
  const at = (n: number) => `/ch/0${n}/mix/fader`
  // 저마다 다른 페이더를 여러 번, 그리고 같은 페이더를 한꺼번에
  await Promise.all(
    all.flatMap((who, i) =>
      [1, 2, -1].map((value) => who.call('change', [{ address: at(i + 1), value }])),
    ),
  )
  const same = await Promise.all(
    all.map((who, i) => who.call('change', [{ address: FADER, value: -1 - i }])),
  )
  expect(same.filter((r) => r.value.ok)).toHaveLength(1)
  expect(same.find((r) => !r.value.ok)!.value.text).toContain('조작하는 중')
  for (const n of [1, 2, 3, 4])
    await vi.waitFor(() => {
      for (const who of all) expect(who.seen.values[at(n)]).toBe(pc.seen.values[at(n)])
      expect(pc.seen.values[at(n)]).toBeCloseTo(sim.get(at(n)) as number, 1)
    })
})

test('잡고 있는 페이더는 2초 동안 다른 기기에서 잠기고, 뮤트는 잠기지 않는다', async () => {
  const a = await tablet('앞 태블릿', HELPER)
  expect((await a.call('change', [{ address: FADER, value: 1 }])).value.ok).toBe(true)
  await vi.waitFor(() => expect(pc.seen.held[FADER]).toBe('앞 태블릿'))
  expect(a.seen.held[FADER]).toBeUndefined()
  expect((await pc.call('change', [{ address: FADER, value: 2 }])).value.text).toContain(
    '앞 태블릿',
  )
  const mute = [{ address: '/ch/04/mix/on', value: false }]
  expect((await pc.call('change', mute)).value.ok).toBe(true)
  await vi.waitFor(
    async () =>
      expect((await pc.call('change', [{ address: FADER, value: 2 }])).value.ok).toBe(true),
    { timeout: 4000, interval: 200 },
  )
  // 거절된 변경은 남의 손을 묶지 않는다
  const main = '/main/st/mix/fader'
  expect((await a.call('change', [{ address: main, value: -1 }])).value.text).toContain('관리자만')
  expect((await pc.call('change', [{ address: main, value: -1 }])).value.text ?? '').not.toContain(
    '조작하는 중',
  )
})

test('끊겼다 이어진 뒤 늦게 도착한 조작은 적용하지 않는다', async () => {
  const a = await tablet('앞 태블릿', HELPER)
  await vi.waitFor(() => expect(a.seen.beat).toBeGreaterThan(0), { timeout: 3000 })
  const mute = [[{ address: '/ch/04/mix/on', value: false }]]
  const late = await a.raw({ name: 'change', args: mute, beat: a.seen.beat - 5 })
  expect(late.error).toContain('늦게')
  expect(sim.get('/ch/04/mix/on')).toBe(true)
  const now = await a.raw({ name: 'change', args: mute, beat: a.seen.beat })
  expect(now.value.ok).toBe(true)
  expect(sim.get('/ch/04/mix/on')).toBe(false)
  // 믹서를 바꾸지 않는 요청은 늦어도 받는다
  expect((await a.raw({ name: 'history', args: [], beat: a.seen.beat - 5 })).error).toBeUndefined()
})

test('신고자는 보기와 신고만 할 수 있다', async () => {
  const r = await tablet('안내석', REPORTER)
  await vi.waitFor(() => expect(r.seen.values[FADER]).toBeDefined())
  const before = sim.writes.length
  const tries: [string, ...unknown[]][] = [
    ['change', [{ address: '/ch/01/mix/on', value: false }], true],
    ['undo', 1, true],
    ['restore', 1],
    ['takeSnapshot', 'x'],
    ['applyProposal', 1, 0, false, true],
    ['ask', '안녕', false],
    ['connect', '127.0.0.1'],
    ['saveLimits', {}],
    ['saveChurch', { gear: 'x', symptoms: [] }],
    ['exportAll'],
    ['savePin', 'admin', '999999'],
    ['setRemote', false],
    ['kick', 1],
    ['closeReport', 1],
    ['saveContact', 'x'],
    ['check', 'wl-battery', true],
    ['saveNote', 'next', 'x'],
    ['login', 'x', ADMIN],
    ['constructor'],
  ]
  for (const t of tries) expect((await r.call(...t)).error, t[0]).toContain('보기만')
  expect(sim.writes.length).toBe(before)

  const helper = await tablet('앞 태블릿', HELPER)
  expect((await r.call('report', ' 뒤쪽이 잘 안 들려요 ')).error).toBeUndefined()
  await vi.waitFor(() => expect(helper.seen.reports).toHaveLength(1))
  expect(helper.seen.reports[0]).toMatchObject({ who: '안내석', text: '뒤쪽이 잘 안 들려요' })
  await helper.call('closeReport', helper.seen.reports[0].id)
  await vi.waitFor(() => expect(pc.seen.reports).toEqual([]))
  for (const t of ['chat', 'log', 'reports', 'remote']) expect(r.seen.kinds.has(t), t).toBe(false)
})

test('같은 사람이 여러 번 알려도 한 줄이고, 다른 신고는 5초에 한 번만 받는다', async () => {
  const r = await tablet('안내석', REPORTER)
  for (let n = 0; n < 5; n++) expect((await r.call('report', '안 들려요')).error).toBeUndefined()
  expect((await r.call('report', '너무 커요')).error).toContain('5초')
  const other = await tablet('뒷자리', REPORTER)
  expect((await other.call('report', '안 들려요')).error).toBeUndefined()
  await vi.waitFor(() => expect(pc.seen.reports).toHaveLength(2))
  const [{ id, at }] = pc.seen.reports
  vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 5000 })
  await r.call('report', '안 들려요')
  await vi.waitFor(() => expect(pc.seen.reports[0].at).toBeGreaterThan(at))
  expect(pc.seen.reports.map((x) => x.id)).toEqual([id, id + 1])
  await r.call('report', '너무 커요')
})

test('방송실에서 확인하면 신고한 그 기기에만 알리고, 끊겨 있었으면 다시 이어질 때 알린다', async () => {
  const [r, other] = [await tablet('안내석', REPORTER), await tablet('뒷자리', REPORTER)]
  const helper = await tablet('앞 태블릿', HELPER)
  await r.call('report', '안 들려요')
  await vi.waitFor(() => expect(helper.seen.reports).toHaveLength(1))
  const { id } = helper.seen.reports[0]
  await helper.call('closeReport', id)
  await vi.waitFor(() => expect(r.seen.noted).toMatchObject({ id, text: '안 들려요' }))
  expect(JSON.stringify(r.seen.noted)).not.toContain('앞 태블릿')
  for (const who of [other, helper, pc]) expect(who.seen.noted ?? null).toBeNull()
  // 이미 확인한 것을 다른 기기에서 또 눌러도 그대로다
  const { at } = r.seen.noted!
  await pc.call('closeReport', id)
  expect(r.seen.noted!.at).toBe(at)

  // 새로 알리면 앞의 확인은 지운다
  vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 5000 })
  await r.call('report', '너무 커요')
  await vi.waitFor(() => expect(r.seen.noted).toBeNull())
  r.ws.close()
  await vi.waitFor(() => expect(pc.seen.reports).toHaveLength(1))
  await pc.call('closeReport', pc.seen.reports[0].id)
  const back = await open(server.remoteURL()!)
  await back.call('resume', r.token)
  await vi.waitFor(() => expect(back.seen.noted).toMatchObject({ text: '너무 커요' }))
  // 지난 예배의 확인은 다시 보이지 않는다
  vi.setSystemTime(Date.now() + 2 * 3600_000)
  const late = await open(server.remoteURL()!)
  await late.call('resume', r.token)
  await vi.waitFor(() => expect(late.seen.noted).toBeNull())
})

test('관리자 연락처는 관리자만 적고, 봉사자까지만 보이며, 설정 백업에 들지 않는다', async () => {
  const CONTACT = '김집사 010-1234-5678'
  const helper = await tablet('앞 태블릿', HELPER)
  const r = await tablet('안내석', REPORTER)
  expect((await helper.call('saveContact', 'x')).error).toContain('관리자만')
  expect((await pc.call('saveContact', ` ${CONTACT} `)).error).toBeUndefined()
  await vi.waitFor(() => expect(helper.seen.shared!.contact).toBe(CONTACT))
  await vi.waitFor(() => expect(r.seen.shared).toBeDefined())
  expect(r.seen.shared!.contact).toBe('')
  expect(JSON.stringify(r.seen.shared)).not.toContain(CONTACT)
  expect((await pc.call('exportAll')).value).not.toContain(CONTACT)
  await pc.call('saveContact', '')
  await vi.waitFor(() => expect(helper.seen.shared!.contact).toBe(''))
})

test('신고자에게는 메모·체크·남긴 말을 보내지 않는다', async () => {
  const SECRET = '김집사 전화'
  const strip = { id: 'ch/04', name: '보컬', kind: '보컬', grp: '', protected: false }
  await pc.call('saveStrip', { ...strip, place: SECRET, memo: SECRET })
  await pc.call('saveAi', { ...pc.seen.shared!.ai, note: SECRET })
  await pc.call('saveNote', 'next', SECRET)
  await pc.call('check', 'wl-battery', true)
  const r = await tablet('안내석', REPORTER)
  await vi.waitFor(() => expect(r.seen.shared).toBeDefined())
  const clean = () => {
    expect(JSON.stringify(r.seen.shared)).not.toContain(SECRET)
    expect(r.seen.shared).toMatchObject({ checks: {}, strips: [{ id: 'ch/04', name: '보컬' }] })
  }
  clean()
  await pc.call('setViewOnly', true)
  await vi.waitFor(() => expect(r.seen.shared!.viewOnly).toBe(true))
  clean()
  expect(JSON.stringify(pc.seen.shared)).toContain(SECRET)
})

test('접속 목록에 마지막으로 이어진 때가 남고, 달라고 하면 주소를 다시 보낸다', async () => {
  const a = await tablet('앞 태블릿', HELPER)
  await vi.waitFor(() => expect(pc.seen.remote!.devices).toHaveLength(1))
  const { at } = pc.seen.remote!.devices[0]
  vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 3600_000 })
  a.ws.close()
  await vi.waitFor(() => expect(pc.seen.remote!.devices[0].online).toBe(false))
  expect(pc.seen.remote!.devices[0].seen - at).toBeGreaterThanOrEqual(3600_000)
  pc.seen.remote = undefined
  await pc.call('tellRemote')
  expect(pc.seen.remote).toBeDefined()
})

test('어느 기기에서 체크해도 한곳에 모이고, 껐다 켜도 남고, 다음 날에는 비어 있다', async () => {
  const a = await tablet('앞 태블릿', HELPER)
  expect((await a.call('check', 'wl-battery', true)).error).toBeUndefined()
  expect((await pc.call('check', 'power-amp', true)).error).toBeUndefined()
  await pc.call('check', 'wl-battery', true)
  const both = { 'wl-battery': { who: '앞 태블릿' }, 'power-amp': { who: '방송실 PC' } }
  for (const who of [a, pc])
    await vi.waitFor(() => expect(who.seen.shared!.checks).toMatchObject(both))
  expect((await a.call('check', 'constructor', true)).error).toContain('모르는 항목')
  // 적은 글은 체크를 건드리지 않고, 두 칸이 서로를 지우지 않는다
  await a.call('saveNote', 'note', ' 무선 2번이 끊김 ')
  await pc.call('saveNote', 'next', '가'.repeat(600))
  const notes = { note: '무선 2번이 끊김', next: '가'.repeat(500) }
  for (const who of [a, pc]) await vi.waitFor(() => expect(who.seen.shared!.notes).toEqual(notes))
  expect((await a.call('saveNote', 'items', 'x')).error).toContain('모르는 항목')

  server.close()
  await boot()
  expect(pc.seen.shared!.checks).toMatchObject(both)
  expect(pc.seen.shared!.notes).toEqual(notes)
  await pc.call('check', 'power-amp', false)
  await vi.waitFor(() => expect(Object.keys(pc.seen.shared!.checks)).toEqual(['wl-battery']))

  // 켜 둔 채 날이 바뀌면 아무것도 누르지 않아도 비워진다
  vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 86_400_000 })
  await vi.waitFor(() => expect(pc.seen.shared!.checks).toEqual({}), { timeout: 7000 })
  expect(pc.seen.shared!.notes).toEqual({ note: '', next: '' })
}, 15_000)

test('「다음 사람에게」는 다음에 쓰는 날 보이고, 새로 남길 때까지 이어진다', async () => {
  const DAY = 86_400_000
  const start = Date.now()
  const go = async (days: number) => {
    vi.useFakeTimers({ toFake: ['Date'], now: start + days * DAY })
    server.close()
    await boot()
    return pc.seen.shared!
  }
  const day = (days: number) => new Date(start + days * DAY).toLocaleDateString('sv')
  expect(pc.seen.shared!.lastNext).toBeNull()
  await pc.call('saveNote', 'next', '건전지 두 개 남음')
  // 적은 날에는 적은 칸에만 보인다
  await vi.waitFor(() => expect(pc.seen.shared!.notes.next).toBe('건전지 두 개 남음'))
  expect(pc.seen.shared!.lastNext).toBeNull()

  const first = { day: day(0), next: '건전지 두 개 남음' }
  expect(await go(7)).toMatchObject({ lastNext: first, notes: { next: '' }, checks: {} })
  // 그날 체크하고 글을 적어도 지난 말은 남는다
  await pc.call('check', 'power-amp', true)
  await pc.call('saveNote', 'note', '무선 2번 끊김')
  await vi.waitFor(() => expect(pc.seen.shared!.notes.note).toBe('무선 2번 끊김'))
  expect(pc.seen.shared!.lastNext).toEqual(first)
  // 새로 남긴 말이 없으면 앞의 것이 이어진다
  expect((await go(14)).lastNext).toEqual(first)
  await pc.call('saveNote', 'next', '건전지 샀음')
  expect((await go(21)).lastNext).toEqual({ day: day(14), next: '건전지 샀음' })
}, 15_000)

test('PIN 없이는 아무것도 볼 수 없고, 5번 틀리면 잠긴다', async () => {
  const x = await open(server.remoteURL()!)
  expect((await x.call('change', [{ address: FADER, value: 1 }])).error).toContain('PIN을 먼저')
  expect((await x.call('history')).error).toContain('PIN을 먼저')
  expect((await x.call('resume', '없는 값')).value).toBe(false)
  expect((await x.call('login', ' ', HELPER)).error).toContain('이름')
  const wrong = await Promise.all(Array.from({ length: 7 }, () => x.call('login', 'x', '0000')))
  expect(wrong.filter((r) => r.error!.includes('맞지 않'))).toHaveLength(5)
  expect((await x.call('login', 'x', HELPER)).error).toContain('1분')
  expect([...x.seen.kinds].filter((k) => k !== 'beat').toSorted()).toEqual(['login', 'reply'])
  vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 61_000 })
  expect((await x.call('login', 'x', HELPER)).error).toBeUndefined()
})

test('사이에 맞는 PIN을 넣어도 틀린 횟수는 그대로 센다', async () => {
  const wrong = async () =>
    (await (await open(server.remoteURL()!)).call('login', 'x', '0000')).error
  for (let n = 0; n < 4; n++) expect(await wrong()).toContain('맞지 않')
  await tablet('앞 태블릿', HELPER)
  expect(await wrong()).toContain('맞지 않')
  expect(await wrong()).toContain('1분')
})

test('접속할 때 PIN을 넣기 전부터 버전을 알려 옛 화면이 스스로 알 수 있다', async () => {
  const a = await tablet('앞 태블릿', HELPER)
  expect(a.seen.versions).toEqual(['1.2.3', '1.2.3'])
  expect(pc.seen.versions).toEqual(['1.2.3'])
})

test('봉사자는 연결·기준·잠금·채널 맵·한도·시간표를 바꾸거나 남을 끊을 수 없다', async () => {
  const helper = await tablet('앞 태블릿', HELPER)
  const strip = { id: 'ch/04', name: 'x', kind: '', grp: '', place: '', protected: true, memo: '' }
  const before = [db.getSetting('mixerIp'), (await pc.call('exportAll')).value]
  await vi.waitFor(() => expect(pc.seen.remote!.devices).toHaveLength(1))
  for (const t of [
    ['connect', '127.0.0.2'],
    ['saveBase'],
    ['setViewOnly', true],
    ['saveSlots', []],
    ['saveStrip', strip],
    ['saveLimits', DEFAULT_LIMITS],
    ['kick', pc.seen.remote!.devices[0].id],
    ['savePreset', 'x', 'all'],
    ['deletePreset', 1],
    ['saveAi', {}],
  ] as [string, ...unknown[]][])
    expect((await helper.call(...t)).error, t[0]).toContain('관리자만')
  expect([db.getSetting('mixerIp'), (await pc.call('exportAll')).value]).toEqual(before)
  expect(db.getSetting('gainBase')).toBeFalsy()
  expect(pc.seen.shared!.viewOnly).toBe(false)
  expect(helper.seen.closed).toBe(0)
})

test('다시 들어올 때는 PIN이 필요 없고, 30일이 지나거나 끊으면 끝난다', async () => {
  const a = await tablet('앞 태블릿', HELPER)
  const twin = await tablet('앞 태블릿', HELPER)
  const pretender = await tablet('방송실 PC', HELPER)
  expect([twin.seen.me!.name, pretender.seen.me!.name]).toEqual(['앞 태블릿 2', '방송실 PC 2'])
  const back = await open(server.remoteURL()!)
  expect((await back.call('resume', a.token)).value).toBe(true)
  expect(back.seen.me).toEqual({ name: '앞 태블릿', role: 'volunteer', local: false })

  await vi.waitFor(() => expect(pc.seen.remote!.devices).toHaveLength(3))
  expect(JSON.stringify(pc.seen.remote)).not.toContain(a.token)
  await pc.call('kick', pc.seen.remote!.devices.find((d) => d.name === '앞 태블릿')!.id)
  await vi.waitFor(() => expect([a.seen.closed, back.seen.closed]).toEqual([4001, 4001]))
  expect((await (await open(server.remoteURL()!)).call('resume', a.token)).value).toBe(false)

  // PIN 을 바꾸면 그 역할로 들어온 기기는 다시 넣어야 한다
  await pc.call('savePin', 'volunteer', '8642')
  await vi.waitFor(() => expect(twin.seen.closed).toBe(4001))

  const admin = await tablet('관리자 폰', ADMIN)
  vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 30 * 86_400_000 })
  void admin.call('history')
  await vi.waitFor(() => expect(admin.seen.closed).toBe(4001))
})

test('로그인은 껐다 켜도 이어지고, 끊기·나가기·PIN 바꾸기·30일은 껐다 켠 뒤에도 지켜진다', async () => {
  const resume = async (token: string) => {
    const t = await open(server.remoteURL()!)
    return { ...t, ok: (await t.call('resume', token)).value as boolean }
  }
  const restart = async () => {
    server.close()
    await boot()
  }
  const a = await tablet('앞 태블릿', HELPER)
  const kicked = await tablet('잃어버린 폰', HELPER)
  const left = await tablet('나간 폰', HELPER)
  const admin = await tablet('관리자 폰', ADMIN)
  await vi.waitFor(() => expect(pc.seen.remote!.devices).toHaveLength(4))
  await pc.call('kick', pc.seen.remote!.devices.find((d) => d.name === '잃어버린 폰')!.id)
  void left.call('logout')
  await vi.waitFor(() => expect(left.seen.closed).toBe(4001))
  // 저장한 것만 보고는 들어올 수 없다
  const saved = db.getSetting('sessions')!
  for (const t of [a, kicked, left, admin]) expect(saved).not.toContain(t.token)

  await restart()
  const back = await resume(a.token)
  expect(back.ok).toBe(true)
  expect(back.seen.me).toEqual({ name: '앞 태블릿', role: 'volunteer', local: false })
  for (const t of [kicked, left]) expect((await resume(t.token)).ok).toBe(false)
  for (const [key] of JSON.parse(db.getSetting('sessions')!))
    expect((await resume(key)).ok).toBe(false)
  // 껐다 켠 뒤에 들어온 기기와 번호나 이름이 겹치면 엉뚱한 기기를 끊게 된다
  const twin = await tablet('앞 태블릿', HELPER)
  expect(twin.seen.me!.name).toBe('앞 태블릿 2')
  await vi.waitFor(() => expect(pc.seen.remote!.devices).toHaveLength(3))
  expect(new Set(pc.seen.remote!.devices.map((d) => d.id)).size).toBe(3)

  await pc.call('savePin', 'volunteer', '8642')
  await vi.waitFor(() => expect(back.seen.closed).toBe(4001))
  await restart()
  expect((await resume(a.token)).ok).toBe(false)
  expect((await resume(admin.token)).ok).toBe(true)

  vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 30 * 86_400_000 })
  await restart()
  expect((await resume(admin.token)).ok).toBe(false)
  expect(pc.seen.remote!.devices).toEqual([])
}, 20_000)

test('API 키와 PIN, 원격 켜기는 PC 에서만, 나머지 설정은 원격 관리자도 할 수 있다', async () => {
  const admin = await tablet('관리자 폰', ADMIN)
  for (const t of [
    ['saveAiKey', 'claude', 'sk-x'],
    ['savePin', 'reporter', ''],
    ['setRemote', false],
    ['setDemo', true],
    ['exportLog'],
    ['startSupport', '', true],
    ['importAll', '{}'],
  ] as [string, ...unknown[]][])
    expect((await admin.call(...t)).error, t[0]).toContain('방송실 PC에서만')
  expect((await admin.call('exportAll')).value).toContain('sorijigi')
  const helper = await tablet('앞 태블릿', HELPER)
  expect((await helper.call('exportAll')).error).toContain('관리자만')
  expect(helper.seen.remote).toBeUndefined()
})

test('PIN 규칙, 끄고 켜기, 다시 켰을 때 이어지기', async () => {
  expect((await pc.call('savePin', 'admin', '1234')).error).toContain('6–12')
  expect((await pc.call('savePin', 'reporter', HELPER)).error).toContain('다른 PIN')
  expect((await pc.call('savePin', '__proto__', '123456')).error).toContain('모르는')
  expect(db.getSetting('pins')).not.toContain(ADMIN)
  const a = await tablet('앞 태블릿', HELPER)
  const url = server.remoteURL()!
  await pc.call('setRemote', false)
  await vi.waitFor(() => expect(a.seen.closed).toBeTruthy())
  expect(server.remoteURL()).toBeUndefined()
  await expect(fetch(url)).rejects.toThrow()
  await pc.call('setRemote', true)
  server.close()
  await boot()
  expect(server.remoteURL()).toBeTruthy()
  await tablet('앞 태블릿', HELPER)
  for (const role of ['admin', 'volunteer', 'reporter']) await pc.call('savePin', role, '')
  await pc.call('setRemote', false)
  expect((await pc.call('setRemote', true)).error).toContain('먼저')
})

test('교회 안쪽 주소와 이 서버가 내준 화면만 받는다', async () => {
  const yes = ['192.168.0.7', '10.1.2.3', '172.16.0.1', '172.31.9.9', '127.0.0.1']
  for (const ip of yes) expect(isLan(ip), ip).toBe(true)
  for (const ip of ['8.8.8.8', '172.32.0.1', '192.169.0.1', '100.64.0.1', '', '::1'])
    expect(isLan(ip), ip).toBe(false)
  const url = server.remoteURL()!
  const bad = new WebSocket(url.replace('http', 'ws'), { origin: 'http://example.com' })
  expect(String((await once(bad, 'error'))[0])).toContain('401')
  // 남의 이름 주소가 이 PC 를 가리키게 꾸민 경우
  const { port } = new URL(url)
  const req = request({
    port,
    host: '127.0.0.1',
    headers: {
      host: `evil.test:${port}`,
      origin: `http://evil.test:${port}`,
      connection: 'Upgrade',
      upgrade: 'websocket',
      'sec-websocket-version': '13',
      'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==',
    },
  }).end()
  const [res] = await once(req, 'response')
  expect(res.statusCode).toBe(401)
})
