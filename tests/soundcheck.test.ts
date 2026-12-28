import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { DEFAULT_LIMITS, KINDS, type Values, type Who } from '../packages/shared/mixer.ts'
import { EQ_STARTS, eqStart, gainStep, judge } from '../packages/shared/soundcheck.ts'
import { openDb, type Db } from '../apps/desktop/src/db/db.ts'
import { ChangeEngine } from '../apps/desktop/src/engine/engine.ts'
import { X32Client } from '../apps/desktop/src/mixer/client.ts'
import { startSim, type Sim } from '../tools/x32-sim/sim.ts'

const who: Who = { name: '봉사자', role: 'volunteer' }
let sim: Sim
let client: X32Client
let db: Db
let engine: ChangeEngine
beforeEach(async () => {
  sim = await startSim(0)
  client = new X32Client('127.0.0.1', sim.port)
  db = openDb(':memory:')
  engine = new ChangeEngine({
    db,
    client: () => client,
    limits: () => DEFAULT_LIMITS,
    named: (v) => v,
    isProtected: () => false,
    isClipping: () => false,
    isHot: () => false,
    isSilent: () => false,
    slots: () => [],
    onLog: () => {},
  })
  await vi.waitFor(() => expect(client.status.phase).toBe('ready'), { timeout: 4000 })
})
afterEach(() => {
  client.close()
  sim.close()
  db.close()
})
const values = (): Values => Object.fromEntries(client.values)
const max = DEFAULT_LIMITS.eqGain[0]

test('라인 체크 판정', () => {
  expect([-128, -40, -24, -6, -3, 0].map(judge)).toEqual([
    'none',
    'low',
    'ok',
    'ok',
    'high',
    'clip',
  ])
})

test('게인은 한도 안에서 알맞은 크기 쪽으로만 움직인다', async () => {
  const gain = '/headamp/000/gain'
  expect(gainStep(values(), 1, -128, 3)).toBeUndefined()
  expect(gainStep(values(), 1, -14, 3)).toBeUndefined()
  expect(gainStep(values(), 1, -40, 3)).toMatchObject({ address: gain, value: 28 })
  const down = gainStep(values(), 1, 0, 3)!
  expect(down).toMatchObject({ address: gain, value: 22 })
  expect(await engine.apply({ who, source: 'manual', items: [down] })).toMatchObject({ ok: true })
  expect(sim.get(gain)).toBeCloseTo(22, 1)
  // 더 올릴 곳이 없으면 버튼이 없다
  expect(gainStep({ ...values(), [gain]: 60 }, 1, -40, 3)).toBeUndefined()
  // 마이크 입력이 없는 채널은 트림으로
  expect(gainStep({ ...values(), '/ch/01/config/source': 0 }, 1, -40, 3)).toMatchObject({
    address: '/ch/01/preamp/trim',
    value: 3,
  })
})

test('모든 EQ 시작점이 안전 규칙을 통과하고, 한 번에 되돌려진다', async () => {
  for (const [i, kind] of Object.keys(EQ_STARTS).entries()) {
    expect(KINDS).toContain(kind)
    const id = `ch/${String(i + 1).padStart(2, '0')}`
    const { items, short } = eqStart(values(), id, kind, max)
    expect(short).toBe(false)
    expect(await engine.apply({ who, source: 'manual', items }), kind).toMatchObject({ ok: true })
    for (const { address, value } of items)
      if (address.endsWith('/g')) expect(sim.get(address)).toBeCloseTo(value as number, 1)
  }
  expect(engine.history()).toHaveLength(Object.keys(EQ_STARTS).length)
  expect((await engine.undo(who, engine.history().at(-1)!.id)).ok).toBe(true)
  expect(sim.get('/ch/01/eq/1/f')).toBeCloseTo(125, 0)
  expect(sim.get('/ch/01/eq/1/g')).toBeCloseTo(0, 1)
  expect(sim.get('/ch/01/preamp/hpon')).toBe(false)
})

test('EQ 시작점은 세기가 멀면 한도만큼만 가고 남았다고 알린다', async () => {
  sim.set('/ch/04/eq/1/g', 9)
  await vi.waitFor(() => expect(values()['/ch/04/eq/1/g']).toBeCloseTo(9, 1))
  const { items, short } = eqStart(values(), 'ch/04', '보컬', max)
  expect(short).toBe(true)
  expect(await engine.apply({ who, source: 'manual', items })).toMatchObject({ ok: true })
  expect(sim.get('/ch/04/eq/1/g')).toBeCloseTo(5, 1)
  expect(sim.get('/ch/04/eq/1/f')).toBeCloseTo(125, 0)
})

test('보기만이면 뮤트·되돌리기도 믹서에 쓰지 않지만, 제안 검사는 된다', async () => {
  const items = [{ address: '/ch/04/mix/fader', value: -3 }]
  const r = await engine.apply({ who, source: 'manual', items })
  if (!r.ok) throw new Error(r.text)
  sim.writes.length = 0
  engine.viewOnly = true
  const mute = [{ address: '/ch/04/mix/on', value: false }]
  expect(await engine.apply({ who, source: 'manual', items: mute })).toMatchObject({ ok: false })
  expect(await engine.undo(who, r.entry!.id)).toMatchObject({ ok: false })
  expect(sim.writes).toEqual([])
  expect(await engine.review({ who, source: 'proposal', items: mute })).toMatchObject({ ok: true })
})
