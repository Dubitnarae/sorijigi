import dgram from 'node:dgram'
import { once } from 'node:events'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { decode, encode, type OscArg } from '../apps/desktop/src/mixer/osc.ts'
import { startSim, type Sim } from '../tools/x32-sim/sim.ts'

let sim: Sim
let sock: dgram.Socket
beforeEach(async () => {
  sim = await startSim(0)
  sock = dgram.createSocket('udp4')
})
afterEach(() => {
  sock.close()
  sim.close()
})

const send = (address: string, args?: OscArg[]) =>
  sock.send(encode(address, args), sim.port, '127.0.0.1')
async function ask(address: string) {
  const reply = once(sock, 'message', { signal: AbortSignal.timeout(1000) })
  send(address)
  return decode((await reply)[0])
}

test('/info 에 모델과 펌웨어로 답한다', async () => {
  const { address, args } = await ask('/info')
  expect(address).toBe('/info')
  expect(args).toHaveLength(4)
  expect(args[2]).toBe('X32C')
})

test('값을 쓰면 다시 읽을 때 그 값이 나온다', async () => {
  send('/ch/01/mix/fader', [{ t: 'f', v: 0.5 }])
  send('/ch/32/config/name', [{ t: 's', v: '설교' }])
  expect((await ask('/ch/01/mix/fader')).args).toEqual([0.5])
  expect((await ask('/ch/32/config/name')).args).toEqual(['설교'])
})

test('깨진 메시지·형식이 다른 값은 무시하고 계속 동작한다', async () => {
  sock.send(Buffer.from([1, 2, 3]), sim.port, '127.0.0.1')
  send('/ch/01/mix/fader', [{ t: 's', v: '큰소리' }])
  expect((await ask('/ch/01/mix/fader')).args[0]).toBeCloseTo(0.75, 2)
})
