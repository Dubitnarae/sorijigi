import { once } from 'node:events'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { WebSocket } from 'ws'
import type { ChatItem, Me, ServerMessage, SupportState } from '../packages/shared/mixer.ts'
import { openDb, type Db } from '../apps/desktop/src/db/db.ts'
import { startServer } from '../apps/desktop/src/server/server.ts'
import { mask } from '../apps/desktop/src/server/support.ts'
import { startSim, type Sim } from '../tools/x32-sim/sim.ts'

const VOCAL = '/ch/04/mix/fader'
const NAME = '김집사마이크'

let sim: Sim
let db: Db
let server: Awaited<ReturnType<typeof startServer>>
let lose: () => void
let tunnels: { closed: boolean }[]
let failures: number
let tries: number

async function open(url: string, origin = url) {
  const ws = new WebSocket(url.replace('http', 'ws'), { origin })
  const seen = {
    raw: '',
    me: undefined as Me | undefined,
    support: undefined as SupportState | null | undefined,
    banner: false,
    ready: false,
    chat: [] as ChatItem[],
  }
  const waiting = new Map<number, (m: { value?: unknown; error?: string }) => void>()
  let id = 0
  ws.on('message', (raw) => {
    const m: ServerMessage = JSON.parse(String(raw))
    if (m.t !== 'meters') seen.raw += String(raw)
    if (m.t === 'me') seen.me = m.me
    if (m.t === 'support') seen.support = m.support
    if (m.t === 'shared') seen.banner = m.shared.support
    if (m.t === 'chat') seen.chat = m.chat.items
    if ((m.t === 'state' || m.t === 'delta') && m.status) seen.ready = m.status.phase === 'ready'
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
let pc: Awaited<ReturnType<typeof open>>

const begin = async (names = false) => {
  expect((await pc.call('startSupport', '보컬이 안 들려요', names)).error).toBeUndefined()
  await vi.waitFor(() => expect(pc.seen.support?.stage).toBe('on'))
  const [url, key] = pc.seen.support!.url.split('/#')
  const ask = async (body?: unknown, auth = key) => {
    const r = await fetch(`${url}/support`, {
      headers: { authorization: `Bearer ${auth}` },
      ...(body !== undefined && { method: 'POST', body: JSON.stringify(body) }),
    })
    return { status: r.status, body: (await r.json()) as any }
  }
  return { url, key, ask }
}
const propose = (address: string, value: string) => ({
  tool: 'propose_changes',
  input: {
    options: [{ title: '올리기', reason: '작아서', effect: '커짐', changes: [{ address, value }] }],
  },
})

beforeEach(async () => {
  sim = await startSim(0)
  db = openDb(':memory:')
  db.setSetting('mixerIp', '127.0.0.1')
  tunnels = []
  failures = tries = 0
  server = await startServer({
    db,
    uiDir: '.',
    port: 0,
    mixerPort: sim.port,
    remotePort: 0,
    remoteHost: '127.0.0.1',
    find: async () => [],
    secret: { seal: (t) => t, open: (t) => t },
    openTunnel: async (port, onLost) => {
      tries++
      if (failures-- > 0) throw new Error('연결이 끊김')
      const t = { closed: false }
      tunnels.push(t)
      lose = onLost
      return { url: `http://127.0.0.1:${port}`, close: () => void (t.closed = true) }
    },
  })
  pc = await open(server.url)
  await vi.waitFor(() => expect(pc.seen.ready).toBe(true), { timeout: 4000 })
  const strip = { id: 'ch/04', name: NAME, kind: '보컬', grp: '', place: '', memo: '' }
  expect((await pc.call('saveStrip', { ...strip, protected: false })).error).toBeUndefined()
})
afterEach(() => {
  server.close()
  sim.close()
  db.close()
})

test('열쇠가 있어야만 보이고, 교회 PIN 으로는 들어올 수 없다', async () => {
  await pc.call('savePin', 'admin', '135790')
  const { url, key, ask } = await begin()
  expect((await ask(undefined, 'x')).status).toBe(401)
  expect((await fetch(`${url}/support`)).status).toBe(401)
  const guest = await open(url)
  expect((await guest.call('login', 'x', '135790')).error).toContain('링크로만')
  expect((await guest.call('resume', 'x')).value).toBe(false)
  expect((await guest.call('history')).error).toContain('링크로만')
  expect(guest.seen.me).toBeUndefined()
  expect((await guest.call('resume', key)).value).toBe(true)
  await vi.waitFor(() => expect(pc.seen.support!.watching).toBe(1))
  // 다른 웹사이트에서 온 연결은 열쇠를 넣어 볼 수도 없다
  const bad = new WebSocket(url.replace('http', 'ws'), { origin: 'https://example.com' })
  expect(String((await once(bad, 'error'))[0])).toContain('401')
})

test('들어온 개발자는 믹서도 설정도 바꿀 수 없고, 링크를 다시 볼 수도 없다', async () => {
  const { url, key } = await begin()
  const dev = await open(url)
  await dev.call('resume', key)
  const before = sim.writes.length
  const tries: [string, ...unknown[]][] = [
    ['change', [{ address: VOCAL, value: 1 }], true],
    ['undo', 1, true],
    ['restore', 1],
    ['applyProposal', 1, 0, false, true],
    ['rejectProposal', 1],
    ['setViewOnly', true],
    ['setService', true],
    ['exportLog'],
    ['exportAll'],
    ['ask', '안녕', false],
    ['stopSupport'],
    ['startSupport', 'x', true],
    ['savePin', 'admin', '999999'],
  ]
  for (const t of tries) expect((await dev.call(...t)).error, t[0]).toBeTruthy()
  expect(sim.writes.length).toBe(before)
  expect(dev.seen.raw).not.toContain(key)
  expect((await dev.call('say', '케이블을 봐 주세요')).error).toBeUndefined()
  await vi.waitFor(() =>
    expect(pc.seen.chat.at(-1)).toMatchObject({ who: '원격 지원', text: '케이블을 봐 주세요' }),
  )
})

test('제안은 카드로만 뜨고, 교회에서 적용을 눌러야 믹서가 바뀐다', async () => {
  const { ask } = await begin()
  const before = sim.writes.length
  expect((await ask(propose(VOCAL, '2'))).status).toBe(200)
  await vi.waitFor(() => expect(pc.seen.chat.at(-1)?.proposal?.status).toBe('open'))
  expect(sim.writes.length).toBe(before)
  const { id, who } = pc.seen.chat.at(-1)!
  expect(who).toBe('원격 지원')
  let r = await pc.call('applyProposal', id, 0, false)
  if (r.value?.need === 'confirm') r = await pc.call('applyProposal', id, 0, false, true)
  expect(r.value.ok).toBe(true)
  expect(sim.get(VOCAL)).toBeCloseTo(2, 0)
  // 적용 결과는 지원하는 쪽에서도 보인다
  expect((await ask()).body.chat.at(-1).proposal.status).toBe('applied')
  // AI 와 같은 안전 규칙
  expect((await ask(propose('/main/st/mix/fader', '0'))).body.error).toContain('메인 출력')
  expect(
    (await ask({ tool: 'ask_user_choice', input: { question: 'a', choices: ['b', 'c'] } })).status,
  ).toBe(400)
  expect((await ask({ tool: '없음' })).status).toBe(400)
  expect((await ask('x'.repeat(70_000))).status).toBe(413)
})

test('이름은 고른 때에만 나간다', async () => {
  // 접속을 끝내고 나간 사람이 체크리스트에 남긴 이름
  const items = { 'power-amp': { who: '박봉사자', at: 1 } }
  const notes = { note: '최봉사자가 늦음', next: '정봉사자에게 열쇠' }
  const day = new Date().toLocaleDateString('sv')
  const last = { day: '2026-12-20', next: '한봉사자가 열쇠를 가짐' }
  db.setSetting('checks', JSON.stringify({ day, items, ...notes, last }))
  // 접속이 끝난 사람도 바꾼 이력에는 남아 있고, 대화의 글에도 나올 수 있다
  db.sql
    .prepare('INSERT INTO change_log (at, who, source, reason, items) VALUES (?, ?, ?, ?, ?)')
    .run(1, '이음길 · 조봉사자', 'manual', '', '[]')
  await pc.call('report', '방송실 PC로 조봉사자에게 알려 주세요')
  await pc.call('saveContact', '010-1234-5678')
  const hidden = await begin()
  const dev = await open(hidden.url)
  await dev.call('resume', hidden.key)
  await dev.call('diagnose', { symptom: 'buried', place: '' })
  await vi.waitFor(() => expect(pc.seen.raw).toContain(NAME))
  const report = await hidden.ask()
  expect(report.body.overview.connected).toBe(true)
  expect(report.body.precheck.findings).toBeDefined()
  const found = await hidden.ask({ tool: 'get_channels', input: { find: ['보컬'] } })
  expect(found.body.result.found.map((f: any) => f.id)).toContain('ch/04')
  for (const text of [dev.seen.raw, JSON.stringify(report.body), JSON.stringify(found.body)])
    expect(text).not.toContain(NAME)
  expect(dev.seen.raw).toContain('power-amp')
  expect(dev.seen.raw).toContain('방송실 PC로 ○○에게')
  for (const name of ['조봉사자', '박봉사자', '최봉사자', '정봉사자', '한봉사자'])
    expect(dev.seen.raw).not.toContain(name)
  await pc.call('stopSupport')
  const shown = await begin(true)
  expect(shown.key).not.toBe(hidden.key)
  expect(JSON.stringify((await shown.ask()).body)).toContain(NAME)
  // 관리자 연락처는 이름을 보내기로 했어도 나가지 않는다
  const named = await open(shown.url)
  await named.call('resume', shown.key)
  expect(named.seen.raw).toContain('"contact":""')
  await pc.call('setViewOnly', true)
  await vi.waitFor(() => expect(named.seen.raw).toContain('"viewOnly":true'))
  for (const raw of [dev.seen.raw, named.seen.raw, JSON.stringify((await shown.ask()).body)])
    expect(raw).not.toContain('010-1234-5678')
})

test('끝내거나 한 시간이 지나거나 터널이 끊기면 바로 닫힌다', async () => {
  const a = await begin()
  expect(pc.seen.banner).toBe(true)
  expect((await pc.call('startSupport', 'x', false)).error).toContain('이미')
  const dev = await open(a.url)
  await dev.call('resume', a.key)
  const gone = once(dev.ws, 'close')
  await pc.call('stopSupport')
  expect((await gone)[0]).toBe(4001)
  await vi.waitFor(() => expect(tunnels[0].closed).toBe(true))
  await expect(a.ask()).rejects.toThrow()
  await vi.waitFor(() => expect([pc.seen.support, pc.seen.banner]).toEqual([null, false]))

  await begin()
  lose()
  await vi.waitFor(() => expect(pc.seen.support).toBeNull())

  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    await pc.call('startSupport', 'x', false)
    vi.advanceTimersByTime(3600_000)
    vi.advanceTimersByTime(1000)
  } finally {
    vi.useRealTimers()
  }
  expect(tunnels[2].closed).toBe(true)
})

test('못 열면 두 번 더 해 보고, 기다리는 사이 끝내면 그만둔다', { timeout: 15_000 }, async () => {
  failures = 2
  const request = begin()
  await vi.waitFor(() => expect(pc.seen.support?.stage).toBe('retrying'))
  expect((await (await request).ask()).status).toBe(200)
  expect(tries).toBe(3)
  await pc.call('stopSupport')

  tries = 0
  failures = 99
  expect((await pc.call('startSupport', 'x', false)).error).toContain('끊김')
  expect(tries).toBe(3)
  await vi.waitFor(() => expect(pc.seen.support).toBeNull())

  tries = 0
  const again = pc.call('startSupport', 'x', false)
  await vi.waitFor(() => expect(pc.seen.support?.stage).toBe('retrying'))
  await pc.call('stopSupport')
  expect((await again).error).toBeUndefined()
  expect(tries).toBe(1)
})

test('이름 가리기는 숫자와 프로그램 낱말을 건드리지 않는다', () => {
  const log = { kind: 'call', name: 'change', who: '홍길동', text: '찬양 12 → 3 dB' }
  expect(mask(log, ['찬양', '12', ''])).toEqual({
    ...log,
    who: '교회',
    text: '○○ 12 → 3 dB',
  })
  expect(mask({ t: 'held', address: 'x', name: '' }, [])).toMatchObject({ name: '' })
  expect(mask({ who: '원격 지원' }, []).who).toBe('원격 지원')
})
