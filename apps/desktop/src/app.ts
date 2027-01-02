// 실제 서버와 데모 서버를 바꿔 끼운다. 데모는 빈 메모리 DB 와 가상 믹서로 돌아,
// 데모에서 한 일이 실제 이력·스냅샷에 섞이거나 실제 믹서로 나가지 않는다.
import { openDb, type Db } from './db/db.ts'
import { NO_LOG } from './log.ts'
import { DEMO_STRIPS, startServer, type Options } from './server/server.ts'
import { config } from './state/config.ts'
import { startSim } from '../../../tools/x32-sim/sim.ts'

const LISTEN_TRIES = 20
const LISTEN_WAIT_MS = 100
/** 데모에서도 그대로 쓰는 설정. AI 설정은 데모에서도 실제 DB 를 쓴다 */
const CARRY = ['limits', 'pins', 'remote']

async function makeDemo(real: Db) {
  const sim = await startSim(0)
  const db = openDb(':memory:')
  for (const key of CARRY) {
    const value = real.getSetting(key)
    if (value) db.setSetting(key, value)
  }
  db.setSetting('mixerIp', '127.0.0.1')
  // 씬 파일을 열면 맞지 않으므로 서버가 지운다(DEMO_STRIPS)
  const bus = { grp: '', place: '', memo: '', protected: false }
  const { saveStrip } = config(db)
  for (const s of DEMO_STRIPS) saveStrip({ ...bus, ...s })
  return { sim, db }
}

export async function startApp(
  options: Omit<Options, 'appDb' | 'demo' | 'switchDemo'>,
  /** 바꾸다가 서버를 다시 열지 못했을 때 */
  onFail: (e: unknown) => void = () => {},
) {
  const { db, log = NO_LOG } = options
  let demo: Awaited<ReturnType<typeof makeDemo>> | undefined
  let closed = false
  let switching = false

  const open = (port: number) =>
    startServer({
      ...options,
      port,
      appDb: db,
      log,
      switchDemo,
      ...(demo && {
        db: demo.db,
        demo: demo.sim,
        mixerPort: demo.sim.port,
        find: async () => [],
        log: { ...log, add: (kind, data) => log.add(kind, { ...data, demo: true }) },
      }),
    })
  /** 방금 닫은 포트가 풀릴 때까지 잠깐 기다린다 */
  async function reopen(port: number) {
    for (let n = 1; ; n++)
      try {
        return await open(port)
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'EADDRINUSE' || n >= LISTEN_TRIES) throw e
        await new Promise((r) => setTimeout(r, LISTEN_WAIT_MS))
      }
  }
  async function switchDemo(on: boolean) {
    if (closed || switching || on === !!demo) return
    switching = true
    try {
      const next = on ? await makeDemo(db) : undefined
      const port = Number(new URL(server.url).port)
      server.close()
      server.forget()
      demo?.sim.close()
      demo?.db.close()
      demo = next
      server = await reopen(port)
      if (closed) server.close()
    } catch (e) {
      log.add('demo-fail', { error: String(e) })
      onFail(e)
    } finally {
      switching = false
    }
  }
  let server = await open(options.port)

  return {
    url: server.url,
    inService: () => server.inService(),
    devices: () => server.devices(),
    remoteOn: () => server.remoteOn(),
    remoteURL: () => server.remoteURL(),
    close() {
      closed = true
      server.close()
      demo?.sim.close()
      demo?.db.close()
    },
  }
}
