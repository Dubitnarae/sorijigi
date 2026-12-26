import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { X32Client } from '../apps/desktop/src/mixer/client.ts'
import { readMeters } from '../apps/desktop/src/mixer/meters.ts'
import { Analysis } from '../apps/desktop/src/state/analysis.ts'
import { startSim, type Sim } from '../tools/x32-sim/sim.ts'

test('미터 묶음을 dB 로 풀고, 모자라거나 모르는 묶음은 버린다', () => {
  const b = Buffer.alloc(4 + 49 * 4)
  b.writeInt32LE(49)
  b.writeFloatLE(1, 4) // 버스 1
  b.writeFloatLE(0.1, 4 + 22 * 4) // 메인 L
  const f = readMeters(2, b)
  if (f?.kind !== 'outputs') throw new Error()
  expect([f.bus[0], f.bus[1], f.main[0]]).toEqual([0, -90, expect.closeTo(-20, 3)])
  const rta = Buffer.alloc(204)
  rta.writeInt16LE(-30 * 256, 4 + 69 * 2)
  expect(readMeters(15, rta)).toMatchObject({ kind: 'rta' })
  expect((readMeters(15, rta) as { bands: number[] }).bands[69]).toBe(-30)
  expect(readMeters(1, Buffer.alloc(8))).toBeUndefined()
  expect(readMeters(7, b)).toBeUndefined()
})

const inputs = (first: number) => ({ kind: 'inputs' as const, ch: [first, ...Array(31).fill(-90)] })

test('요약: 피크·평균·클리핑 횟수·무신호, 오래된 값은 빠진다', () => {
  let now = 0
  const a = new Analysis(() => now)
  for (const db of [-20, 0, 0, -20, 0, -20]) {
    now += 50
    a.add(inputs(db))
  }
  expect(a.summary('ch/1')).toMatchObject({ peak: 0, clips: 2, noSignal: false })
  expect(a.summary('ch/1')!.average).toBeCloseTo(-2.9, 0)
  expect(a.summary('ch/2')).toMatchObject({ noSignal: true, clips: 0 })
  expect(a.clipping('ch/1')).toBe(true)
  for (let i = 0; i < 2000; i++) {
    now += 50
    a.add(inputs(-20))
  }
  expect(a.summary('ch/1')).toMatchObject({ peak: -20, clips: 0 })
  expect(a.summary('ch/99')).toBeUndefined()
})

test('하울링: 버티는 봉우리만 알리고, 울렸다 작아지는 음은 알리지 않는다', () => {
  const run = (level: (ms: number) => number) => {
    let now = 0
    const a = new Analysis(() => now)
    for (; now < 1500; now += 50) {
      const bands = Array(100).fill(-50)
      bands[60] = level(now)
      a.add({ kind: 'rta', bands })
    }
    return a.feedback()
  }
  expect(run(() => -20)).toHaveLength(1)
  expect(run((ms) => -40 + ms / 60)[0].hz).toBeGreaterThan(1200)
  expect(run((ms) => -15 - ms / 60)).toEqual([])
  expect(run((ms) => (ms % 500 < 400 ? -20 : -50))).toEqual([])
  expect(run(() => -40)).toEqual([])
})

test('하울링: 드럼에 잠깐 묻혀도 잡고, 이어지는 음악 음에는 뜨지 않는다', () => {
  /** 하울링 의심이 떠 있던 비율 */
  const run = (at: (ms: number) => { level: number; around?: number }) => {
    let now = 0
    let rang = 0
    const a = new Analysis(() => now)
    for (; now < 20_000; now += 50) {
      const { level, around = -50 } = at(now)
      const bands = Array(100).fill(around)
      bands[60] = Math.max(level, around)
      a.add({ kind: 'rta', bands })
      if (a.feedback().length) rang++
    }
    return rang / 400
  }
  // 드럼이 0.5초마다 주변까지 크게 만든다
  expect(run((ms) => ({ level: -20, around: ms % 500 < 100 ? -18 : -50 }))).toBeGreaterThan(0.8)
  // 건반: 1.2초마다 새로 치고 초당 8 dB 씩 작아진다
  expect(run((ms) => ({ level: -15 - ((ms % 1200) / 1000) * 8 }))).toBe(0)
  // 같은 음을 짧게 끊어 되풀이한다
  expect(run((ms) => ({ level: ms % 500 < 300 ? -20 : -50 }))).toBe(0)
})

let sim: Sim
let client: X32Client
let a: Analysis
beforeEach(async () => {
  sim = await startSim(0)
  client = new X32Client('127.0.0.1', sim.port)
  a = new Analysis()
  client.on('meters', (f) => a.add(f))
  await vi.waitFor(() => expect(a.latest().main).toHaveLength(2), { timeout: 4000 })
})
afterEach(() => {
  client.close()
  sim.close()
})
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))

test('가상 믹서: 하울링을 2초 안에 잡고, 평소 음악에는 조용하다', async () => {
  await wait(3000)
  expect(a.alerts([])).toEqual([])
  sim.scene = 'feedback'
  await vi.waitFor(() => expect(a.feedback()).toHaveLength(1), { timeout: 2000, interval: 20 })
  expect(a.feedback()[0].hz).toBeGreaterThan(2200)
  expect(a.feedback()[0].hz).toBeLessThan(2800)
  sim.scene = 'normal'
  await vi.waitFor(() => expect(a.feedback()).toEqual([]), { timeout: 1000 })
}, 10000)

test('가상 믹서: 킥 클리핑과 방송 무음을 알린다', async () => {
  sim.scene = 'clip'
  await vi.waitFor(() => expect(a.alerts([])).toMatchObject([{ kind: 'clip', ch: 7 }]), 3000)
  sim.scene = 'nocast'
  await wait(200)
  const late = new Analysis()
  client.on('meters', (f) => late.add(f))
  await wait(300)
  expect(late.alerts(['bus/16'])).toMatchObject([{ kind: 'broadcast' }])
  expect(late.alerts(['bus/15'])).toEqual([])
})

test('미터가 끊기면 저절로 다시 구독한다', async () => {
  let blocked = 0
  sim.drop = (address) => address === '/renew' && ++blocked > 0
  let last = performance.now()
  client.on('meters', () => (last = performance.now()))
  await wait(14_000) // 갱신이 막혀 10초 뒤 끊긴다
  expect(blocked).toBeGreaterThan(0)
  expect(performance.now() - last).toBeLessThan(300)
}, 20_000)
