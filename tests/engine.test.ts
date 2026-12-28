import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import {
  DEFAULT_LIMITS,
  type LogEntry,
  type SceneAct,
  type Slot,
  type Value,
  type Who,
} from '../packages/shared/mixer.ts'
import { summarize } from '../apps/desktop/src/state/summary.ts'
import { openDb, type Db } from '../apps/desktop/src/db/db.ts'
import { ChangeEngine } from '../apps/desktop/src/engine/engine.ts'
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
let hot = false
let slots: Slot[] = []
beforeEach(async () => {
  sim = await startSim(0)
  client = new X32Client('127.0.0.1', sim.port)
  db = openDb(':memory:')
  logs = []
  hot = false
  slots = []
  engine = new ChangeEngine({
    db,
    client: () => client,
    limits: () => DEFAULT_LIMITS,
    named: (v) => v,
    isProtected: (a) => a.startsWith('/ch/10/'),
    isClipping: (a) => a === '/headamp/008/gain',
    isHot: () => hot,
    isSilent: (a) => a.startsWith('/ch/16/'),
    slots: () => slots,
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

test('되돌리기로 소리가 켜지면 묻고, 끄는 되돌리기와 복원은 묻지 않는다', async () => {
  const last = () => engine.history()[0].id
  for (const [address, off] of [
    ['/ch/04/mix/on', false],
    ['/config/mute/2', true],
  ] as const) {
    await put(address, off)
    const id = last()
    const asked = await engine.undo(admin, id)
    expect(asked).toMatchObject({ ok: false, need: 'confirm' })
    expect(JSON.stringify(asked)).toContain('켭니다')
    expect(sim.get(address)).toBe(off)
    expect((await engine.undo(admin, id, true)).ok).toBe(true)
    expect(sim.get(address)).toBe(!off)
    // 되돌린 것을 다시 되돌리면 꺼지는 쪽이라 묻지 않는다
    expect((await engine.undo(admin, last())).ok).toBe(true)
    const items = engine.compare(admin, { [address]: !off })
    expect((await engine.restore(admin, '복원: x', items)).ok).toBe(true)
  }
})

test('여러 개를 되돌릴 때는 목록을 볼 수 있고, 막힌 것만 빼고 되돌린다', async () => {
  const other = '/ch/10/mix/fader' // 보호 채널이라 봉사자는 못 바꾼다
  const [a, b] = [FADER, other].map((x) => sim.get(x) as number)
  const items = [FADER, other].map((address) => ({ address, value: -12 }))
  const r = await engine.apply({ who: admin, source: 'manual', items })
  if (!r.ok) throw new Error(r.text)
  const list = engine.undoDiff(helper, r.entry!.id)
  expect(list).toMatchObject([
    { address: FADER, to: expect.closeTo(a, 1) },
    { address: other, to: expect.closeTo(b, 1), blocked: expect.stringContaining('보호') },
  ])
  expect((await engine.undo(helper, r.entry!.id, true)).ok).toBe(true)
  expect(sim.get(FADER)).toBeCloseTo(a, 1)
  expect(sim.get(other)).toBeCloseTo(-12, 1)
})

test('급한 뮤트는 다른 조작이 끝나기를 기다리지 않는다', async () => {
  const mute = async (address: string, value: Value) => {
    const start = performance.now()
    expect((await put(address, value)).ok).toBe(true)
    return performance.now() - start
  }
  // 페이더를 확 내리는 중
  const slow = put(FADER, -40)
  expect(await mute('/ch/04/mix/on', false)).toBeLessThan(250)
  expect(sim.get(FADER)).toBeGreaterThan(-39)
  expect(await mute('/config/mute/2', true)).toBeLessThan(250)
  expect((await slow).ok).toBe(true)
  // 여러 개를 복원하는 중
  const items = [5, 6, 7].map((n) => ({ address: `/ch/0${n}/mix/fader`, from: 0, to: -30 }))
  const restore = engine.restore(admin, '복원: x', items)
  expect(await mute('/ch/08/mix/on', false)).toBeLessThan(250)
  expect((await restore).ok).toBe(true)
  expect(engine.history().every((e) => e.result === 'ok')).toBe(true)
})

test('앞의 작업이 같은 채널을 켜는 중이면 뮤트는 그 뒤에 들어가 꺼진 채로 남는다', async () => {
  sim.set('/ch/04/mix/on', false)
  sim.set('/bus/01/mix/on', false)
  await vi.waitFor(() => expect(client.values.get('/bus/01/mix/on')).toBe(false))
  const items = ['/ch/04/mix/on', '/bus/01/mix/on'].map((address) => ({
    address,
    from: false,
    to: true,
  }))
  const both = [{ address: FADER, from: 0, to: -30 }, ...items]
  const first = engine.apply({
    who: admin,
    source: 'manual',
    items: [{ address: FADER, value: 3 }],
  })
  const restore = engine.restore(admin, '복원: x', both) // 줄에서 기다리는 작업도 본다
  const mutes = [put('/ch/04/mix/on', false), put('/bus/02/mix/on', false)]
  for (const r of await Promise.all([first, restore, ...mutes])) expect(r.ok).toBe(true)
  expect(sim.get('/ch/04/mix/on')).toBe(false)
  expect(sim.get('/bus/02/mix/on')).toBe(false)
})

test('디스크가 가득 차 기록하지 못해도 믹서는 바뀌고, 그 사실을 알린다', async () => {
  const id = await put(FADER, -3).then((r) => (r.ok ? r.entry!.id : 0))
  db.sql.exec(`
    CREATE TRIGGER full1 BEFORE INSERT ON change_log BEGIN SELECT RAISE(ABORT, 'disk is full'); END;
    CREATE TRIGGER full2 BEFORE UPDATE ON change_log BEGIN SELECT RAISE(ABORT, 'disk is full'); END;
  `)
  expect(await put('/ch/04/mix/on', false)).toMatchObject({
    ok: true,
    entry: null,
    note: expect.stringContaining('기록'),
  })
  expect(sim.get('/ch/04/mix/on')).toBe(false)
  // 이어지는 페이더 기록을 고쳐 적지 못해도, 되돌린 표시를 못 해도 같다
  expect(await put(FADER, -5)).toMatchObject({ ok: true })
  expect(sim.get(FADER)).toBeCloseTo(-5, 1)
  expect(await engine.undo(admin, id, true)).toMatchObject({ ok: true })
  expect(sim.get(FADER)).toBeCloseTo(0, 1)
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

test('예배 모드의 AI 제안은 4개까지이고, 카드를 만든 뒤 값이 바뀌었으면 확인으로도 덮어쓸 수 없다', async () => {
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
  engine.service = true
  expect(await propose(five)).toMatchObject({ ok: false, need: 'no' })
  engine.service = false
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

test('메인이 이미 크면 키우는 제안만 막고, 줄이는 제안과 사람의 손은 막지 않는다', async () => {
  hot = true
  const card = (address: string, value: Value) =>
    engine.apply({ who: admin, source: 'proposal', items: [{ address, value }], confirmed: true })
  for (const [a, v] of [
    [FADER, 2],
    ['/headamp/003/gain', 60],
    ['/dca/1/fader', 1],
    ['/ch/04/mix/01/level', 3],
  ] as [string, Value][])
    expect(await card(a, v), a).toMatchObject({ need: 'no', text: expect.stringContaining('메인') })
  expect(sim.writes).toEqual([])
  expect((await card(FADER, -1)).ok).toBe(true)
  expect((await put(FADER, 1)).ok).toBe(true)
})

test('뮤트를 푸는 것은 확인하기 전에는 믹서에 쓰지 않는다', async () => {
  for (const [a, on] of [
    ['/ch/04/mix/on', true],
    ['/dca/1/on', true],
    ['/config/mute/1', false],
    ['/main/st/mix/on', true],
  ] as [string, boolean][]) {
    sim.set(a, !on)
    expect(await put(a, on), a).toMatchObject({ ok: false, need: 'confirm' })
    expect(sim.writes, a).toEqual([])
    expect(sim.get(a), a).toBe(!on)
    expect((await put(a, on, admin, true)).ok, a).toBe(true)
    expect(sim.get(a), a).toBe(on)
    sim.writes.length = 0
  }
})

test('메인과 모니터로 보내는 양도 한 번에 뛰지 않고 20번에 나눠 움직인다', async () => {
  for (const a of ['/main/st/mix/fader', '/ch/04/mix/01/level']) {
    sim.writes.length = 0
    sim.set(a, -5)
    const to = -15
    expect((await put(a, to)).ok, a).toBe(true)
    expect(sim.writes, a).toEqual(Array(20).fill(a))
    expect(sim.get(a), a).toBeCloseTo(to, 0)
  }
})

test('복원은 뮤트 그룹을 켜는 것이 맨 먼저, 푸는 것이 맨 나중이다', async () => {
  sim.set('/config/mute/1', true)
  await vi.waitFor(() => expect(client.values.get('/config/mute/1')).toBe(true))
  engine.takeSnapshot('리허설')
  const [{ id }] = engine.snapshots()
  sim.set('/config/mute/1', false)
  sim.set('/config/mute/2', true)
  sim.set(FADER, -5)
  await vi.waitFor(() => expect(client.values.get(FADER)).toBeCloseTo(-5, 1))
  await vi.waitFor(() => expect(engine.diff(admin, id)).toHaveLength(3))
  expect((await engine.restore(admin, '리허설', engine.diff(admin, id))).ok).toBe(true)
  expect(sim.writes[0]).toBe('/config/mute/1')
  expect(sim.writes.at(-1)).toBe('/config/mute/2')
  expect(sim.writes).toContain(FADER)
})

test('믹서에 쓰기 전에 이전 값부터 적어 둔다', async () => {
  const write = vi.spyOn(client, 'write').mockImplementation(() => {
    throw new Error('쓰는 순간 꺼짐')
  })
  await put(FADER, 2)
  write.mockRestore()
  expect(engine.history()[0]).toMatchObject({
    result: 'failed',
    items: [{ address: FADER, before: expect.closeTo(0, 1), after: expect.closeTo(2, 1) }],
  })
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

test('믹서에 쓰는 코드는 변경 엔진뿐이다', () => {
  const root = join(import.meta.dirname, '../apps/desktop/src')
  const users = readdirSync(root, { recursive: true, encoding: 'utf8' })
    .filter((f) => f.endsWith('.ts') && !f.endsWith('osc.ts')) // osc.ts 의 write 는 Buffer 것
    .filter((f) =>
      /\.write\(|writeLeaf\(|\.recall\(|\.store\(|\.aim\(/.test(
        readFileSync(join(root, f), 'utf8'),
      ),
    )
    .map((f) => f.replaceAll('\\', '/'))
  expect(users.toSorted()).toEqual(['engine/engine.ts', 'mixer/client.ts', 'mixer/params.ts'])
})

const SUNDAY1: SceneAct = { do: 'load', n: 1, name: 'SUNDAY 1' }
const scene = (act: SceneAct, who = admin, confirmed = true) =>
  engine.scene(who, act, 'manual', confirmed)

test('씬은 확인을 받고 한 번만 부르며, 부르기 전 상태를 남기고 새 값을 모두 읽는다', async () => {
  const asked = await scene(SUNDAY1, admin, false)
  expect(asked).toMatchObject({ ok: false, need: 'confirm' })
  expect(JSON.stringify(asked)).toMatch(/01번\(SUNDAY 1\).*팬텀/)
  expect(sim.writes).toEqual([])

  expect(await scene(SUNDAY1)).toMatchObject({ ok: true })
  expect(sim.writes).toEqual(['/load'])
  expect(client.values.get(FADER)).toBeCloseTo(-5, 1)
  expect(client.values.get('/ch/12/mix/on')).toBe(false)
  expect(await client.scene()).toBe('01 SUNDAY 1')
  expect(logs.at(-1)).toMatchObject({ reason: '씬 01 SUNDAY 1 부르기', items: [], result: 'ok' })

  // 되돌리기로는 돌아오지 않고, 남겨 둔 상태로 복원한다
  expect(await engine.undo(admin, logs.at(-1)!.id, true)).toMatchObject({ ok: false, need: 'no' })
  const [saved] = engine.snapshots()
  expect(saved.reason).toBe('씬 01 부르기 전')
  expect((await engine.restore(admin, '복원', engine.diff(admin, saved.id))).ok).toBe(true)
  expect(sim.get(FADER)).toBeCloseTo(0, 1)
  const text = summarize(engine.history().toReversed(), {}, 0, Date.now())
  expect(text).toContain('씬 01 SUNDAY 1 부르기')
  expect(text).toContain('씬을 부른 뒤 달라진 것')
  expect(summarize(engine.history().toReversed(), {}, 0, Date.now(), false)).not.toContain('SUNDAY')
}, 15_000)

test('예배 모드, 보기만, 신고자, 정해 두지 않은 씬은 부르지 못한다', async () => {
  const no = async (act: SceneAct, who = admin) => {
    const r = await scene(act, who)
    expect(r).toMatchObject({ ok: false, need: 'no' })
    return JSON.stringify(r)
  }
  expect(await no(SUNDAY1, helper)).toContain('정해 둔 씬만')
  slots = [{ day: 0, start: '11:00', end: '12:00', name: '', scene: 1 }]
  expect(await engine.reviewScene(helper, SUNDAY1)).toMatchObject({ ok: true })
  await no(SUNDAY1, { name: '신고자', role: 'reporter' })
  engine.service = true
  expect(await no(SUNDAY1)).toContain('예배 모드')
  engine.service = false
  engine.viewOnly = true
  await no(SUNDAY1)
  engine.viewOnly = false
  expect(await no({ do: 'load', n: 50, name: '' })).toContain('비어')
  expect(await no({ do: 'load', n: 1.5, name: '' })).toContain('번호')
  // 목록을 본 뒤 믹서에서 다른 씬이 되었다
  sim.sceneName(1, 'OTHER')
  expect(await no(SUNDAY1)).toContain('그사이')
  expect(sim.writes).toEqual([])
  expect(logs).toEqual([])
})

test('지금 예배에 정해 둔 것과 다른 씬이면 그렇게 묻는다', async () => {
  slots = [{ day: new Date().getDay(), start: '00:00', end: '24:00', name: '', scene: 2 }]
  expect(JSON.stringify(await scene(SUNDAY1, admin, false))).toContain('정해 둔 씬은 02번')
})

test('빈 칸에는 봉사자도 저장하고, 덮어쓰기는 관리자가 확인한 뒤에만 한다', async () => {
  await put(FADER, 3)
  sim.writes.length = 0
  const save = (n: number, name: string, old?: string): SceneAct => ({ do: 'save', n, name, old })
  expect(await scene(save(3, 'EASTER'), helper, false)).toMatchObject({ ok: true })
  expect(await engine.scenes()).toContainEqual({ n: 3, name: 'EASTER' })
  // 그사이 찬 칸, 봉사자의 덮어쓰기, 0번, 한글 이름
  for (const [act, who] of [
    [save(3, 'NEW'), admin],
    [save(3, 'NEW', 'EASTER'), helper],
    [save(0, 'NEW', '가상 믹서'), admin],
    [save(4, '부활절'), admin],
  ] as const)
    expect(await scene(act, who), act.name).toMatchObject({ ok: false, need: 'no' })
  expect(await scene(save(3, 'NEW', 'EASTER'), admin, false)).toMatchObject({ need: 'confirm' })
  expect(sim.writes).toEqual(['/save'])
  expect(await scene(save(3, 'NEW', 'EASTER'))).toMatchObject({ ok: true })

  sim.set(FADER, -20)
  expect((await scene({ do: 'load', n: 3, name: 'NEW' })).ok).toBe(true)
  expect(client.values.get(FADER)).toBeCloseTo(3, 1)
}, 15_000)

test('믹서가 답하지 않으면 다시 보내지 않고 확인하지 못했다고 알린다', async () => {
  let sent = 0
  sim.drop = (a) => a === '/load' && !!++sent
  const r = await scene(SUNDAY1)
  expect(r).toMatchObject({ ok: false, need: 'no' })
  expect(JSON.stringify(r)).toContain('확인하지 못했습니다')
  expect(sent).toBe(1)
  expect(logs.at(-1)!.result).toBe('failed')
  // 그 뒤에도 다른 변경은 된다
  sim.drop = () => false
  expect((await put(FADER, 2)).ok).toBe(true)
}, 15_000)

test('씬을 부르는 동안 급히 끈 것은 씬이 덮지 않게 뒤에 한다', async () => {
  const loading = scene(SUNDAY1)
  await vi.waitFor(() => expect(sim.writes).toContain('/load'))
  const mute = put('/ch/04/mix/on', false)
  expect((await loading).ok).toBe(true)
  expect((await mute).ok).toBe(true)
  expect(sim.writes.indexOf('/ch/04/mix/on')).toBeGreaterThan(sim.writes.indexOf('/load'))
  expect(sim.get('/ch/04/mix/on')).toBe(false)
}, 15_000)
