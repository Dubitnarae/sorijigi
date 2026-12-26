import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { X32Client } from '../apps/desktop/src/mixer/client.ts'
import { discover } from '../apps/desktop/src/mixer/discover.ts'
import { LEAVES, NODES } from '../apps/desktop/src/mixer/params.ts'
import { startSim, type Sim } from '../tools/x32-sim/sim.ts'

let sim: Sim
let client: X32Client
beforeEach(async () => {
  sim = await startSim(0)
  client = new X32Client('127.0.0.1', sim.port)
})
afterEach(() => {
  client.close()
  sim.close()
})
const phase = (p: string, timeout = 5000) =>
  vi.waitFor(() => expect(client.status.phase).toBe(p), { timeout, interval: 10 })

test('켜면 3초 안에 전체 상태를 읽고, 쓰기 명령은 하나도 보내지 않는다', async () => {
  const progress: number[] = []
  client.on('status', (s) => progress.push(s.progress))
  const start = performance.now()
  await phase('ready')
  expect(performance.now() - start).toBeLessThan(3000)
  expect(client.values.size).toBe(LEAVES.size)
  expect(client.values.get('/ch/01/config/name')).toBe('설교')
  expect(client.status).toMatchObject({ model: 'X32C', firmware: '4.06', missing: [], progress: 1 })
  expect(progress.some((p) => p > 0.2 && p < 0.8)).toBe(true)
  expect(sim.writes).toEqual([])
})

test('믹서에서 바꾼 값이 1초 안에 반영된다', async () => {
  await phase('ready')
  const changes: Record<string, unknown> = {}
  client.on('change', (c) => Object.assign(changes, c))
  sim.set('/ch/05/mix/fader', -10)
  sim.set('/ch/05/mix/on', false)
  await vi.waitFor(() => expect(client.values.get('/ch/05/mix/on')).toBe(false), { timeout: 1000 })
  expect(client.values.get('/ch/05/mix/fader')).toBeCloseTo(-10, 1)
  expect(Object.keys(changes)).toEqual(['/ch/05/mix/fader', '/ch/05/mix/on'])
})

test('답이 5번에 1번꼴로 빠져도 끝까지 읽는다', async () => {
  let n = 0
  sim.drop = (address) => address === '/node' && ++n % 5 === 0
  await phase('ready', 8000)
  expect(client.status.missing).toEqual([])
  expect(client.values.size).toBe(LEAVES.size)
}, 10000)

test('끝내 답이 없는 묶음은 적어 두고 넘어간다', async () => {
  sim.drop = (address, [node]) => address === '/node' && node === 'mtx/06/grp'
  await phase('ready', 8000)
  expect(client.status.missing).toEqual(['mtx/06/grp'])
}, 10000)

test('믹서가 꺼졌다 켜지면 끊김을 알리고, 다시 읽어 그사이 바뀐 값을 맞춘다', async () => {
  await phase('ready')
  const { port } = sim
  sim.close()
  await phase('offline', 5000)
  sim = await startSim(port)
  sim.set('/ch/01/mix/fader', -20)
  await phase('ready', 5000)
  expect(client.values.get('/ch/01/mix/fader')).toBeCloseTo(-20, 1)
}, 15000)

test('한 번쯤 생존 확인이 빠져도 끊긴 것으로 보지 않는다', async () => {
  await phase('ready')
  let dropped = 0
  sim.drop = (address) => address === '/info' && dropped++ < 2
  const seen: string[] = []
  client.on('status', (s) => seen.push(s.phase))
  await new Promise((r) => setTimeout(r, 4000))
  expect(dropped).toBeGreaterThan(2)
  expect(seen).toEqual([])
}, 10000)

test('믹서에서 씬을 부르면 전체를 다시 읽는다', async () => {
  await phase('ready')
  const asked = new Set<unknown>()
  sim.drop = (address, [node]) => (address === '/node' && asked.add(node), false)
  client.receive({ address: '/-show/prepos/current', args: [3] })
  expect(client.status.phase).toBe('syncing')
  await phase('ready')
  expect(asked.size).toBe(NODES.length)
})

test('자동 검색으로 믹서를 찾는다', async () => {
  const found = await discover({ from: ['127.0.0.1'], to: '127.0.0.1', port: sim.port, ms: 300 })
  expect(found).toEqual([{ ip: '127.0.0.1', name: '가상 믹서', model: 'X32C', firmware: '4.06' }])
})
