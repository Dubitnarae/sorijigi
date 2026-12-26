// 한 바퀴를 기다려야 해서 오래 걸린다. 다른 시험과 함께 돌도록 파일을 나눠 둔다
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { X32Client } from '../apps/desktop/src/mixer/client.ts'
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
const phase = (p: string) =>
  vi.waitFor(() => expect(client.status.phase).toBe(p), { timeout: 5000, interval: 10 })

test('알림을 놓쳐도 천천히 다시 읽어 맞추고, 화면에서 같아 보이는 값은 바꾸지 않는다', async () => {
  await phase('ready')
  sim.set('/ch/09/mix/fader', -7.33) // /node 답은 0.1 단위라 이것과 조금 다르다
  await vi.waitFor(() => expect(client.values.get('/ch/09/mix/fader')).toBeLessThan(-7))
  const changes: string[] = []
  client.on('change', (c) => changes.push(...Object.keys(c)))
  sim.set('/ch/05/mix/on', false, true)
  sim.set('/dca/2/fader', -12, true)
  await vi.waitFor(
    () => {
      expect(client.values.get('/ch/05/mix/on')).toBe(false)
      expect(client.values.get('/dca/2/fader')).toBeCloseTo(-12, 1)
    },
    { timeout: 20_000, interval: 50 },
  )
  expect(changes.toSorted()).toEqual(['/ch/05/mix/on', '/dca/2/fader'])
  expect(sim.writes).toEqual([])
}, 25_000)
