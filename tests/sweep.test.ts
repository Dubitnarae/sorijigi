// 채널 점검: 분석기(RTA)를 채널마다 옮겨 가며 듣고, 끝나면 되돌리고, 찾은 것을 카드로 만든다
import { once } from 'node:events'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { WebSocket } from 'ws'
import type { Alert, Chat, ServerMessage, Sweep } from '../packages/shared/mixer.ts'
import { openDb, type Db } from '../apps/desktop/src/db/db.ts'
import { bandHz } from '../apps/desktop/src/mixer/meters.ts'
import { startServer } from '../apps/desktop/src/server/server.ts'
import { judge } from '../apps/desktop/src/state/sweep.ts'
import { startSim, type Sim } from '../tools/x32-sim/sim.ts'

// 보통 말소리의 3분의 1 옥타브 크기(Byrne 1994 의 LTASS). 가상 믹서의 어림값과 따로 둔다
const LTASS: [number, number][] = [
  [20, 25], [63, 38.6], [80, 43.5], [100, 54.4], [125, 57.7], [160, 56.8], [200, 60.2], [250, 60.3],
  [315, 59], [400, 62.1], [500, 62.1], [630, 60.5], [800, 56.8], [1000, 53.7], [1250, 53],
  [1600, 52], [2000, 48.7], [2500, 48.1], [3150, 46.8], [4000, 45.6], [5000, 44.5], [6300, 44.3],
  [8000, 43.7], [10000, 43.4], [16000, 41], [20000, 38],
] // prettier-ignore
const speech = (hz: number) => {
  const n = Math.max(1, LTASS.findIndex(([f]) => f >= hz)) // prettier-ignore
  const [[f0, d0], [f1, d1]] = [LTASS[n - 1], LTASS[n]]
  return d0 + ((d1 - d0) * Math.log(hz / f0)) / Math.log(f1 / f0) - 100
}
/** change 만큼 달라진 말소리 80장 */
const said = (change: (hz: number, n: number) => number = () => 0) =>
  Array.from({ length: 80 }, (_, n) =>
    Array.from({ length: 100 }, (_, i) => speech(bandHz(i)) + change(bandHz(i), n)),
  )
const found = (change?: (hz: number, n: number) => number) =>
  judge(said(change)).issues.map((i) => i.what)

test('판정: 보통 말소리와 조금 다른 목소리에는 아무것도 뜨지 않는다', () => {
  expect(found()).toEqual([])
  // 게인이 달라도 같다
  expect(found(() => -25)).toEqual([])
  // 가까이 대고 말해 저음이 는 정도, 밝은 목소리, ㅅ 이 섞인 말
  expect(found((hz) => (hz < 300 ? 5 : 0))).toEqual([])
  expect(found((hz) => (hz > 2000 ? 5 : 0))).toEqual([])
  expect(found((hz, n) => (hz > 5000 && n % 8 === 0 ? 10 : 0))).toEqual([])
})

test('판정: 흠마다 그것만 잡고 주파수를 알려 준다', () => {
  expect(found((hz) => (hz < 90 ? 25 : 0))).toEqual(['rumble'])
  const mud = judge(said((hz) => (hz > 200 && hz < 320 ? 16 : 0))).issues
  expect(mud).toMatchObject([{ what: 'mud' }])
  expect(mud[0].hz).toBeGreaterThan(200)
  expect(mud[0].hz).toBeLessThan(320)
  expect(found((hz) => (hz > 1800 ? -14 : 0))).toEqual(['dull'])
  const hiss = judge(said((hz, n) => (hz > 6500 && hz < 8000 && n % 5 === 0 ? 30 : 0))).issues
  expect(hiss).toMatchObject([{ what: 'hiss' }])
  expect(hiss[0].hz).toBeGreaterThan(6400)
  expect(hiss[0].hz).toBeLessThan(8000)
})

let sim: Sim
let db: Db
let server: Awaited<ReturnType<typeof startServer>>
let pc: Awaited<ReturnType<typeof join>>
async function join(url: string, pin?: string) {
  const ws = new WebSocket(url.replace('http', 'ws'), { origin: url })
  const seen = {
    chat: {} as Chat,
    sweep: undefined as Sweep | undefined,
    alerts: [] as Alert[],
    ready: false,
  }
  const waiting = new Map<number, (m: { value?: unknown; error?: string }) => void>()
  let id = 0
  ws.on('message', (raw) => {
    const m: ServerMessage = JSON.parse(String(raw))
    if (m.t === 'chat') seen.chat = m.chat
    if (m.t === 'sweep') seen.sweep = m.sweep
    if (m.t === 'alerts') seen.alerts.push(...m.alerts)
    if ((m.t === 'state' || m.t === 'delta') && m.status) seen.ready = m.status.phase === 'ready'
    if (m.t === 'reply') waiting.get(m.id)?.(m)
  })
  await once(ws, 'open')
  const call = (name: string, ...args: unknown[]) =>
    new Promise<{ value?: any; error?: string }>((done) => {
      waiting.set(++id, done)
      ws.send(JSON.stringify({ id, name, args }))
    })
  if (pin) expect((await call('login', '기기', pin)).error).toBeUndefined()
  return { seen, call }
}
const boot = async (frames = 20) => {
  server = await startServer({
    db,
    uiDir: '.',
    port: 0,
    mixerPort: sim.port,
    remotePort: 0,
    remoteHost: '127.0.0.1',
    find: async () => [],
    secret: { seal: (t) => t, open: (t) => t },
    sweepPace: { settleMs: 150, frames, waitMs: 3000, retryMs: 300 },
  })
  pc = await join(server.url)
  await vi.waitFor(() => expect(pc.seen.ready).toBe(true), { timeout: 4000 })
}
beforeEach(async () => {
  sim = await startSim(0)
  db = openDb(':memory:')
  db.setSetting('mixerIp', '127.0.0.1')
  await boot()
})
afterEach(() => {
  server.close()
  sim.close()
  db.close()
})
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
const start = async (chs?: number[]) =>
  expect((await pc.call('startSweep', chs)).error).toBeUndefined()
const hearing = (rta: number) => vi.waitFor(() => expect(sim.rta).toBe(rta), { timeout: 4000 })
const finished = async () => {
  await vi.waitFor(() => expect(pc.seen.sweep!.on).toBe(false), { timeout: 20_000, interval: 20 })
  return pc.seen.sweep!
}
const issues = (s: Sweep) =>
  Object.fromEntries(s.results.map((r) => [r.ch, r.problem ?? r.issues.map((i) => i.what)]))

test('목소리 마이크만 차례로 듣고, 분석기를 되돌리고, 소리는 하나도 바꾸지 않는다', async () => {
  await wait(300)
  await start()
  expect((await pc.call('startSweep')).error).toContain('이미')
  const s = await finished()
  expect(s).toMatchObject({ chs: [1, 2, 3, 4, 5, 6], end: '' })
  expect(issues(s)).toEqual({ 1: ['mud'], 2: ['rumble'], 3: [], 4: ['hiss'], 5: [], 6: [] })
  expect(sim.rta).toBe(70)
  expect(new Set(sim.writes)).toEqual(new Set(['/-stat/rtasource']))
  expect((await pc.call('history')).value).toEqual([])
}, 30_000)

test('찾은 것을 카드로 만들고, 적용한 뒤 다시 들으면 나아져 있다', async () => {
  await start([1, 2])
  await finished()
  expect((await pc.call('sweepCard', 2, 'rumble')).error).toBeUndefined()
  const card = pc.seen.chat.items.at(-1)!
  expect(card.proposal!.options[0].items).toMatchObject([{ address: '/ch/02/preamp/hpon' }])
  expect(sim.get('/ch/02/preamp/hpon')).toBe(false) // 누르기 전에는 그대로
  expect((await pc.call('applyProposal', card.id, 0, false, true)).value.ok).toBe(true)

  expect((await pc.call('sweepCard', 1, 'mud')).error).toBeUndefined()
  const mud = pc.seen.chat.items.at(-1)!
  expect(mud.proposal!.options[0].items.map((i) => i.address)).toContain('/ch/01/eq/3/g')
  expect((await pc.call('applyProposal', mud.id, 0, false, true)).value.ok).toBe(true)
  // 바꾼 뒤에는 다시 듣기 전까지 같은 카드를 또 만들지 않는다
  expect((await pc.call('sweepCard', 1, 'mud')).error).toContain('다시 들은 뒤')
  // 조금만 깎인 상태로 돌려 두면 다시 들어도 같은 자리가 가장 세다
  sim.set('/ch/01/eq/3/g', -1)
  await start([1])
  await finished()
  // 또 먹먹하다고 하면 새 칸을 쓰지 않고 그 칸을 더 줄인다
  expect((await pc.call('sweepCard', 1, 'mud')).error).toBeUndefined()
  const again = pc.seen.chat.items.at(-1)!.proposal!.options[0].items
  expect(again).toEqual([
    { address: '/ch/01/eq/3/g', from: expect.closeTo(-1, 0), to: expect.closeTo(-4, 0) },
  ])

  await start([2])
  // 다시 듣지 않은 채널의 결과는 남는다
  expect(issues(await finished())).toMatchObject({ 1: ['mud'], 2: [] })
  expect((await pc.call('sweepCard', 2, 'rumble')).error).toContain('바뀌었습니다')
  expect((await pc.call('sweepCard', 1, 'toString')).error).toContain('바뀌었습니다')
}, 30_000)

test('보호한 채널은 카드로 만들지 않고 이유를 알린다', async () => {
  const strip = { id: 'ch/01', name: '', kind: '설교', grp: '', place: '', memo: '' }
  await pc.call('saveStrip', { ...strip, protected: true })
  await start([1])
  await finished()
  expect((await pc.call('sweepCard', 1, 'mud')).error).toContain('보호된 채널')
  expect(pc.seen.chat.items).toEqual([])
}, 15_000)

test('멈추면 바로 되돌리고, 듣던 채널의 결과는 남기지 않는다', async () => {
  await start([1, 2, 3])
  await hearing(99)
  await pc.call('stopSweep')
  const s = await finished()
  expect(sim.rta).toBe(70)
  expect(s.end).toContain('멈췄습니다')
  expect(s.results.map((r) => r.ch)).toEqual([1])
}, 15_000)

test('믹서에서 누가 분석기를 만지면 멈추고, 그 사람이 고른 것을 둔다', async () => {
  await start([1, 2])
  await hearing(98)
  sim.rta = 120
  expect((await finished()).end).toContain('누가')
  expect(sim.rta).toBe(120)
  expect(db.getSetting('rtaBack')).toBe('')
}, 15_000)

test('믹서가 분석기를 바꿔 주지 않거나 답하지 않으면 그렇다고 알린다', async () => {
  sim.drop = (address, args) => address === '/-stat/rtasource' && args.length > 0
  await start([1])
  expect((await finished()).end).toContain('바꾸지 않아')
  expect(sim.rta).toBe(70)
  sim.drop = (address) => address === '/-stat/rtasource'
  await start([1])
  expect((await finished()).end).toContain('읽지 못해')
  expect(pc.seen.sweep!.results).toEqual([])
}, 15_000)

test('점검하다 프로그램이 꺼져도 다시 켜면 되돌린다', async () => {
  await start([3])
  await hearing(100)
  server.close()
  await wait(1000)
  expect(sim.rta).toBe(100)
  await boot()
  await hearing(70)
}, 15_000)

test('믹서가 잠깐 답하지 않아도 끝내 되돌린다', async () => {
  await start([3, 4])
  await hearing(100)
  sim.drop = () => true // 미터는 계속 온다
  expect((await finished()).end).toContain('저절로 되돌립니다')
  expect(sim.rta).toBe(100)
  sim.drop = () => false
  await hearing(70)
  await vi.waitFor(() => expect(pc.seen.sweep!.end).toContain('되돌렸습니다'), 2000)
}, 30_000)

test('믹서와 끊기면 멈추고, 다시 이어지면 되돌린다', async () => {
  await start([3, 4])
  await hearing(100)
  const { port } = sim
  sim.close()
  expect((await finished()).end).toContain('끊겼거나')
  sim = await startSim(port)
  sim.rta = 100
  await vi.waitFor(() => expect(sim.rta).toBe(70), 8000)
}, 30_000)

test('예배 모드와 보기만, 신고자는 시작할 수 없고, 예배 모드가 켜지면 멈춘다', async () => {
  await pc.call('setViewOnly', true)
  expect((await pc.call('startSweep')).error).toContain('보기만')
  await pc.call('setViewOnly', false)
  await start([1, 2])
  await hearing(98)
  await pc.call('setService', true)
  expect((await finished()).end).toContain('예배 모드')
  expect(sim.rta).toBe(70)
  expect((await pc.call('startSweep')).error).toContain('예배 모드')

  await pc.call('savePin', 'reporter', '1357')
  await pc.call('setRemote', true)
  const reporter = await join(server.remoteURL()!, '1357')
  expect((await reporter.call('startSweep')).error).toContain('보기만')
  expect(reporter.seen.sweep).toBeUndefined()
}, 15_000)

test('소리가 없으면 듣지 못했다고 알리고, 고르지 않으면 시작하지 않는다', async () => {
  sim.scene = 'dead'
  await start([1])
  const s = await finished()
  expect(s.results).toMatchObject([{ ch: 1, issues: [], problem: expect.stringContaining('소리') }])
  expect((await pc.call('startSweep', [99])).error).toContain('골라')
  for (let c = 1; c <= 6; c++) sim.set(`/ch/0${c}/config/name`, 'x')
  await wait(200)
  expect((await pc.call('startSweep')).error).toContain('목소리인지')
}, 15_000)

test('울리는 마이크를 찾고, 점검하는 동안에는 메인 하울링으로 잘못 알리지 않는다', async () => {
  server.close()
  await boot(60)
  sim.rta = 98 // 메인이 아니라 채널을 듣게 해 두어 시작 전 경고가 섞이지 않게 한다
  sim.scene = 'feedback'
  await start([1])
  const s = await finished()
  expect(s.results[0].issues[0]).toMatchObject({ what: 'howl' })
  expect(s.results[0].issues[0].hz).toBeGreaterThan(2300)
  expect(s.results[0].issues[0].hz).toBeLessThan(2700)
  expect(pc.seen.alerts.filter((a) => a.kind === 'feedback')).toEqual([])
}, 15_000)
