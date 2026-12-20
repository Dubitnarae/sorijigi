import { once } from 'node:events'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { WebSocket } from 'ws'
import type { MixerInfo, MixerStatus, ServerMessage, Values } from '../packages/shared/mixer.ts'
import { openDb, type Db } from '../apps/desktop/src/db/db.ts'
import { startServer } from '../apps/desktop/src/server/server.ts'
import { startSim, type Sim } from '../tools/x32-sim/sim.ts'

let sim: Sim
let db: Db
let dir: string
let server: Awaited<ReturnType<typeof startServer>>
beforeEach(async () => {
  sim = await startSim(0)
  db = openDb(':memory:')
  dir = mkdtempSync(join(tmpdir(), 'sorijigi-'))
  writeFileSync(join(dir, 'index.html'), '<p>화면</p>')
})
afterEach(() => {
  server.close()
  sim.close()
  db.close()
})
const start = async (mixers: MixerInfo[] = []) =>
  (server = await startServer({
    db,
    uiDir: join(dir),
    port: 0,
    mixerPort: sim.port,
    find: async () => mixers,
  }))

async function join1() {
  const ws = new WebSocket(server.url.replace('http', 'ws'), { origin: server.url })
  const seen = { values: {} as Values, status: null as MixerStatus | null, errors: [] as string[] }
  ws.on('message', (raw) => {
    const m: ServerMessage = JSON.parse(String(raw))
    if (m.t === 'state') Object.assign(seen, { values: m.values, status: m.status })
    if (m.t === 'delta') {
      Object.assign(seen.values, m.values)
      seen.status = m.status ?? seen.status
    }
    if (m.t === 'error') seen.errors.push(m.text)
  })
  await once(ws, 'open')
  return { ws, seen }
}
const ready = (seen: { status: MixerStatus | null }) =>
  vi.waitFor(() => expect(seen.status?.phase).toBe('ready'), { timeout: 4000 })

test('처음 켰을 때 믹서가 한 대만 보이면 저절로 붙고 주소를 기억한다', async () => {
  await start([{ ip: '127.0.0.1', name: 'a', model: 'X32C', firmware: '4' }])
  const { seen } = await join1()
  await ready(seen)
  expect(seen.values['/ch/01/config/name']).toBe('설교')
  expect(db.getSetting('mixerIp')).toBe('127.0.0.1')
  sim.set('/ch/01/mix/fader', -20)
  await vi.waitFor(() => expect(seen.values['/ch/01/mix/fader']).toBeCloseTo(-20, 1))
  // 늦게 들어온 화면도 전체 상태를 받는다
  const late = await join1()
  await ready(late.seen)
  expect(late.seen.values['/ch/01/mix/fader']).toBeCloseTo(-20, 1)
  expect(sim.writes).toEqual([])
})

test('주소를 직접 넣어 연결하고, 잘못된 주소는 알려 준다', async () => {
  await start()
  const { ws, seen } = await join1()
  ws.send('깨진 글')
  ws.send('null')
  ws.send(JSON.stringify({ t: 'connect', host: '믹서' }))
  await vi.waitFor(() => expect(seen.errors).toHaveLength(1))
  ws.send(JSON.stringify({ t: 'connect', host: '127.0.0.1' }))
  await ready(seen)
})

test('다른 웹사이트에서는 붙을 수 없고, 화면 폴더 밖의 파일은 내주지 않는다', async () => {
  await start()
  const bad = new WebSocket(server.url.replace('http', 'ws'), { origin: 'https://example.com' })
  const [err] = await once(bad, 'error')
  expect(String(err)).toContain('401')
  expect(await (await fetch(server.url)).text()).toContain('화면')
  writeFileSync(join(dir, '..', 'sorijigi-secret.txt'), 'x')
  for (const p of ['/..%2fsorijigi-secret.txt', '/..%5csorijigi-secret.txt', '/%00', '/없음'])
    expect((await fetch(server.url + p)).status, p).toBe(404)
})
