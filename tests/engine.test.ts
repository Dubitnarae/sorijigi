import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { DEFAULT_LIMITS, type LogEntry, type Value, type Who } from '../packages/shared/mixer.ts'
import { openDb, type Db } from '../apps/desktop/src/db/db.ts'
import { ChangeEngine } from '../apps/desktop/src/engine/engine.ts'
import { check, type Check } from '../apps/desktop/src/engine/rules.ts'
import { same } from '../apps/desktop/src/mixer/params.ts'
import { X32Client } from '../apps/desktop/src/mixer/client.ts'
import { startSim, type Sim } from '../tools/x32-sim/sim.ts'

const admin: Who = { name: '방송실', role: 'admin' }
const helper: Who = { name: '봉사자', role: 'volunteer' }
let sim: Sim
let client: X32Client
let db: Db
let engine: ChangeEngine
let logs: LogEntry[]
beforeEach(async () => {
  sim = await startSim(0)
  client = new X32Client('127.0.0.1', sim.port)
  db = openDb(':memory:')
  logs = []
  engine = new ChangeEngine({
    db,
    client: () => client,
    limits: () => DEFAULT_LIMITS,
    isProtected: (a) => a.startsWith('/ch/10/'),
    isClipping: (a) => a === '/headamp/008/gain',
    isHot: () => false,
    isSilent: (a) => a.startsWith('/ch/16/'),
    onLog: (e) => logs.push(e),
  })
  await vi.waitFor(() => expect(client.status.phase).toBe('ready'), { timeout: 4000 })
})
afterEach(() => {
  client.close()
  sim.close()
  db.close()
})
const FADER = '/ch/04/mix/fader'
const put = (address: string, value: Value, who = admin, confirmed = false) =>
  engine.apply({ who, source: 'manual', items: [{ address, value }], confirmed })

test('한도 안의 변경은 들어가고, 확인되고, 기록된다', async () => {
  expect(await put(FADER, 2)).toMatchObject({ ok: true })
  expect(sim.get(FADER)).toBeCloseTo(2, 1)
  expect(client.values.get(FADER)).toBeCloseTo(2, 1)
  expect(logs).toHaveLength(1)
  expect(logs[0]).toMatchObject({ who: '방송실', source: 'manual', result: 'ok', undone: false })
})

test('한도를 넘으면 믹서에 아무것도 보내지 않는다', async () => {
  const r = await put(FADER, 7)
  expect(r).toMatchObject({ ok: false, need: 'no' })
  expect(JSON.stringify(r)).toContain('6 dB')
  expect(sim.writes).toEqual([])
  expect(logs).toEqual([])
})

test('여러 항목 중 하나라도 막히면 모두 하지 않는다', async () => {
  const items = [
    { address: FADER, value: 1 },
    { address: '/ch/05/mix/fader', value: 9 },
  ]
  expect(await engine.apply({ who: admin, source: 'manual', items })).toMatchObject({ ok: false })
  expect(sim.writes).toEqual([])
})

test('조금씩 여러 번 올려도 30초 누적 한도에서 막힌다', async () => {
  for (const v of [2, 4, 6]) expect((await put(FADER, v)).ok).toBe(true)
  expect(await put(FADER, 8)).toMatchObject({ ok: false, need: 'no' })
  expect(sim.get(FADER)).toBeCloseTo(6, 1)
})

test('큰 변경은 0.5초에 걸쳐 조금씩 움직인다', async () => {
  const start = performance.now()
  await put(FADER, -20)
  expect(performance.now() - start).toBeGreaterThan(400)
  expect(sim.writes.length).toBe(20)
  expect(sim.get(FADER)).toBeCloseTo(-20, 1)
})

test('되돌리면 정확히 이전 값이 된다', async () => {
  sim.set(FADER, -7.3)
  const before = sim.get(FADER)
  const r = await put(FADER, -3)
  if (!r.ok) throw new Error(r.text)
  expect((await engine.undo(admin, r.entry!.id)).ok).toBe(true)
  expect(same(FADER, sim.get(FADER), before)).toBe(true)
  expect(engine.entry(r.entry!.id)!.undone).toBe(true)
  expect(await engine.undo(admin, r.entry!.id)).toMatchObject({ ok: false })
})

test('페이더를 끄는 동안의 변경은 한 줄이고, 되돌리면 처음 값으로 간다', async () => {
  for (const v of [1, 2, 3]) await put(FADER, v)
  expect(engine.history()).toHaveLength(1)
  await engine.undo(admin, engine.history()[0].id)
  expect(sim.get(FADER)).toBeCloseTo(0, 1)
})

test('그사이 다른 곳에서 바뀌었으면 덮어쓰기 전에 묻는다', async () => {
  await put(FADER, 2)
  const { id } = engine.history()[0]
  sim.set(FADER, -5)
  expect(await engine.undo(admin, id)).toMatchObject({ ok: false, need: 'confirm' })
  expect(sim.get(FADER)).toBeCloseTo(-5, 1)
  expect(await engine.undo(admin, id, true)).toMatchObject({ ok: true })
  expect(sim.get(FADER)).toBeCloseTo(0, 1)
})

test('AI 제안은 4개까지이고, 카드를 만든 뒤 값이 바뀌었으면 확인으로도 덮어쓸 수 없다', async () => {
  const propose = (items: { address: string; value: Value }[], from = 0) =>
    engine.apply({
      who: admin,
      source: 'proposal',
      items,
      confirmed: true,
      expected: new Map([[FADER, from]]),
    })
  expect(await propose([{ address: FADER, value: 2 }], -5)).toMatchObject({ ok: false, need: 'no' })
  const five = [1, 2, 3, 5, 6].map((n) => ({ address: `/ch/0${n}/mix/fader`, value: -1 }))
  expect(await propose(five)).toMatchObject({ ok: false, need: 'no' })
  expect(sim.writes).toEqual([])
  expect((await propose([{ address: FADER, value: 2 }])).ok).toBe(true)
})

test('한도는 화면 값이 아니라 믹서의 지금 값으로 따진다', async () => {
  sim.set(FADER, -20)
  client.values.set(FADER, 0) // 알림이 빠져 앱이 모르는 상황
  expect(await put(FADER, 2)).toMatchObject({ ok: false })
})

test('쓰기가 한 번 빠지면 다시 보내고, 계속 빠지면 실패로 기록한다', async () => {
  let lost = 0
  sim.drop = (a, args) => a === FADER && args.length > 0 && lost++ < 1
  expect((await put(FADER, 1)).ok).toBe(true)
  expect(sim.get(FADER)).toBeCloseTo(1, 1)
  sim.drop = (a, args) => a === '/ch/05/mix/fader' && args.length > 0
  expect(await put('/ch/05/mix/fader', 1)).toMatchObject({ ok: false })
  expect(engine.history()[0]).toMatchObject({ result: 'failed' })
})

test('팬은 한도 없이 움직이고 되돌릴 수 있지만, AI 제안과 메인은 안 된다', async () => {
  const PAN = '/ch/04/mix/pan'
  engine.service = true
  const r = await put(PAN, -60, helper)
  if (!r.ok) throw new Error(r.text)
  expect(sim.get(PAN)).toBeCloseTo(-60)
  expect((await engine.undo(helper, r.entry!.id)).ok).toBe(true)
  expect(sim.get(PAN)).toBeCloseTo(0)
  const items = [{ address: PAN, value: 20 }]
  expect(await engine.apply({ who: admin, source: 'proposal', items })).toMatchObject({
    ok: false,
    need: 'no',
  })
  expect((await put('/main/st/mix/pan', 20)).ok).toBe(false)
  expect((await put('/ch/10/mix/pan', 20, helper)).ok).toBe(false) // 보호된 채널
})

test('찌그러지고 있는 입력은 게인을 올릴 수 없고 내릴 수는 있다', async () => {
  expect(await put('/headamp/008/gain', 26)).toMatchObject({ ok: false, need: 'no' })
  expect((await put('/headamp/008/gain', 22)).ok).toBe(true)
})

test('연결이 끊기면 바꾸지 않는다', async () => {
  sim.close()
  await vi.waitFor(() => expect(client.status.phase).toBe('offline'), { timeout: 5000 })
  expect(await put(FADER, 1)).toMatchObject({ ok: false })
  sim = await startSim(0)
}, 10000)

test('잘못된 값·모르는 항목·라우팅은 거부한다', async () => {
  for (const [a, v] of [
    [FADER, '큰소리'],
    [FADER, NaN],
    [FADER, null],
    ['/ch/04/mix/on', 1],
    ['/ch/04/eq/1/type', '없는 모양'],
    ['/config/routing/IN/1-8', 'A1-8'],
    ['/ch/04/config/name', '이름'],
    ['/없음', 1],
  ] as [string, Value][])
    expect((await put(a, v, admin, true)).ok, `${a} ${v}`).toBe(false)
  expect(sim.writes).toEqual([])
})

test('스냅샷: 바뀐 것만 미리 보여 주고, 복원하면 그때 값이 된다', async () => {
  engine.takeSnapshot('성탄 리허설')
  const [{ id }] = engine.snapshots()
  expect(engine.diff(admin, id)).toEqual([])
  sim.set(FADER, -40)
  sim.set('/ch/04/mix/on', false)
  sim.set('/headamp/000/phantom', false)
  sim.set('/main/st/mix/fader', -10)
  await vi.waitFor(() => expect(client.values.get('/main/st/mix/fader')).toBeCloseTo(-10, 1))
  const diff = engine.diff(helper, id)
  expect(new Set(diff.map((d) => d.address))).toEqual(
    new Set([FADER, '/ch/04/mix/on', '/main/st/mix/fader']),
  )
  expect(diff.find((d) => d.address.startsWith('/main'))!.blocked).toContain('관리자')
  expect((await engine.restore(helper, '성탄 리허설', diff)).ok).toBe(true)
  expect(sim.get(FADER)).toBeCloseTo(0, 1)
  expect(sim.get('/ch/04/mix/on')).toBe(true)
  expect(sim.get('/main/st/mix/fader')).toBeCloseTo(-10, 1)
  // 소리를 켜는 것은 값이 자리를 잡은 뒤 맨 마지막
  expect(sim.writes.at(-1)).toBe('/ch/04/mix/on')
  expect(engine.history()[0].source).toBe('restore')
})

test('자동 스냅샷은 50개까지만 두고, 이름 붙인 것은 지우지 않는다', () => {
  engine.takeSnapshot('직접')
  for (let i = 0; i < 52; i++) engine.takeSnapshot('자동', true)
  expect(engine.snapshots()).toHaveLength(51)
  expect(engine.snapshots().at(-1)!.reason).toBe('직접')
})

const base: Check = {
  address: FADER,
  to: 0,
  now: 0,
  before: 0,
  role: 'admin',
  source: 'manual',
  service: false,
  limits: DEFAULT_LIMITS,
  isProtected: false,
}
test.each<[string, Partial<Check>, 'no' | 'confirm' | undefined]>([
  ['페이더 +6', { to: 6 }, undefined],
  ['페이더 +7', { to: 7 }, 'no'],
  ['예배 중 페이더 +4', { to: 4, service: true }, 'no'],
  ['손으로 내리기는 자유', { to: -90 }, undefined],
  ['AI 제안은 내리기도 한도', { to: -7, source: 'proposal' }, 'no'],
  ['맨 아래에서 -24까지', { now: -90, before: -90, to: -24 }, undefined],
  ['맨 아래에서 0으로', { now: -90, before: -90, to: 0 }, 'no'],
  ['내렸다가 제자리로', { now: -20, before: 0, to: 0 }, undefined],
  ['게인 +4', { address: '/headamp/000/gain', now: 20, before: 20, to: 24 }, 'no'],
  ['EQ 세기 -5', { address: '/ch/01/eq/1/g', to: -5 }, 'no'],
  ['예배 중 EQ 주파수', { address: '/ch/01/eq/1/f', to: 500, service: true }, 'no'],
  ['모니터 센드 +4', { address: '/ch/01/mix/03/level', to: 4 }, 'no'],
  ['DCA +5', { address: '/dca/1/fader', to: 5 }, 'no'],
  ['하이패스 150', { address: '/ch/01/preamp/hpf', now: 80, to: 150 }, undefined],
  ['하이패스 200', { address: '/ch/01/preamp/hpf', now: 80, to: 200 }, 'no'],
  ['하이패스 173에서 160', { address: '/ch/01/preamp/hpf', now: 173, to: 160 }, undefined],
  ['예배 중 하이패스 끄기', { address: '/ch/01/preamp/hpon', to: false, service: true }, 'no'],
  ['뮤트 켜기', { address: '/ch/01/mix/on', now: true, to: false }, undefined],
  ['뮤트 해제', { address: '/ch/01/mix/on', now: false, to: true }, 'confirm'],
  ['뮤트 그룹 해제', { address: '/config/mute/1', now: true, to: false }, 'confirm'],
  ['메인: 봉사자', { address: '/main/st/mix/fader', to: -1, role: 'volunteer' }, 'no'],
  ['메인: AI', { address: '/main/st/mix/fader', to: -1, source: 'proposal' }, 'no'],
  ['메인: 예배 중 관리자', { address: '/main/st/mix/on', to: false, service: true }, 'no'],
  ['메인: 관리자', { address: '/main/st/mix/fader', to: -1 }, undefined],
  ['팬텀: 관리자', { address: '/headamp/000/phantom', to: true }, 'confirm'],
  ['팬텀: AI', { address: '/headamp/000/phantom', to: true, source: 'proposal' }, 'no'],
  ['보호 채널: 봉사자', { isProtected: true, role: 'volunteer', to: 1 }, 'no'],
  ['보호 채널: AI', { isProtected: true, source: 'proposal', to: 1 }, 'no'],
  ['AI: 메인이 클 때 올리기', { source: 'proposal', hot: true, to: 1 }, 'no'],
  [
    'AI: 메인이 클 때 소리 켜기',
    { address: '/ch/01/mix/on', source: 'proposal', hot: true, now: false, to: true },
    'no',
  ],
  ['AI: 메인이 클 때 내리기', { source: 'proposal', hot: true, to: -1 }, undefined],
  ['손: 메인이 클 때 올리기', { hot: true, to: 1 }, undefined],
  ['AI: 무신호 채널 올리기', { source: 'proposal', silent: true, to: 1 }, 'no'],
  [
    'AI: 무신호 채널 켜기',
    { address: '/ch/01/mix/on', source: 'proposal', silent: true, now: false, to: true },
    'confirm',
  ],
  ['AI: 모니터 센드', { address: '/ch/01/mix/03/level', source: 'proposal', to: 2 }, 'confirm'],
  ['신고자', { role: 'reporter', to: -1 }, 'no'],
  ['신고자 되돌리기', { role: 'reporter', to: -1, source: 'restore' }, 'no'],
  ['라우팅', { address: '/config/routing/IN/1-8', to: 'A1-8' }, 'no'],
])('규칙: %s', (_, c, need) => expect(check({ ...base, ...c })?.need).toBe(need))

test('믹서에 쓰는 코드는 변경 엔진뿐이다', () => {
  const root = join(import.meta.dirname, '../apps/desktop/src')
  const users = readdirSync(root, { recursive: true, encoding: 'utf8' })
    .filter((f) => f.endsWith('.ts') && !f.endsWith('osc.ts')) // osc.ts 의 write 는 Buffer 것
    .filter((f) => /\.write\(|writeLeaf\(/.test(readFileSync(join(root, f), 'utf8')))
    .map((f) => f.replaceAll('\\', '/'))
  expect(users.toSorted()).toEqual(['engine/engine.ts', 'mixer/client.ts', 'mixer/params.ts'])
})
