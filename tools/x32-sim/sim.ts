// 가상 믹서: 실물 X32 Compact 대신 OSC 질문에 답한다. 소리는 나지 않는다.
import dgram from 'node:dgram'
import { once } from 'node:events'
import { headamp, two, type Value } from '../../packages/shared/mixer.ts'
import { decode, encode, type OscArg } from '../../apps/desktop/src/mixer/osc.ts'
import { formatNode, LEAVES, writeLeaf } from '../../apps/desktop/src/mixer/params.ts'

/** 실물과 같은 값: 구독은 10초 뒤 끊기고, 동시에 4대까지 */
const REMOTE_MS = 10_000
const REMOTE_MAX = 4

export type Sim = {
  port: number
  /** 받은 쓰기 명령(테스트 확인용) */
  writes: string[]
  /** true 를 돌려주면 그 메시지를 못 받은 것으로 친다(유실 흉내) */
  drop: (address: string, args: unknown[]) => boolean
  get: (address: string) => Value
  /** 믹서 앞에서 손으로 바꾼 것처럼 값을 바꾸고 구독자에게 알린다 */
  set: (address: string, value: Value) => void
  close: () => void
}

const NAMES =
  '설교,사회,인도자,보컬 1,보컬 2,보컬 3,킥,스네어,탐,오버헤드 L,오버헤드 R,베이스,일렉,어쿠스틱,건반 L,건반 R'
const DCA_NAMES = '드럼,베이스,기타,건반,코러스,인도자,설교,효과'

function initialValues() {
  const values = new Map<string, OscArg>()
  for (const [address, kind] of LEAVES)
    values.set(address, { t: kind.osc, v: kind.osc === 's' ? '' : 0 } as OscArg)
  const put = (address: string, value: Value) => values.set(address, writeLeaf(address, value))

  for (const address of LEAVES.keys()) {
    if (/\/(mix(\/\d\d)?|dca\/\d|eq)\/on$/.test(address) || /^\/dca\/\d\/on$/.test(address))
      put(address, true)
    else if (/\/mix\/fader$/.test(address) || /^\/dca\/\d\/fader$/.test(address)) put(address, 0)
    else if (/\/pan$|\/trim$|\/eq\/\d\/g$/.test(address)) put(address, 0)
    else if (/\/mix\/st$/.test(address)) put(address, true)
    else if (/\/eq\/\d\/type$/.test(address)) put(address, 'PEQ')
    else if (/\/eq\/\d\/q$/.test(address)) put(address, 2)
    else if (/\/eq\/\d\/f$/.test(address))
      put(address, [125, 500, 2000, 8000, 4000, 12000][Number(address.at(-3)) - 1])
    else if (/\/headamp\/\d+\/gain$/.test(address)) put(address, 25)
  }
  for (let c = 1; c <= 32; c++) {
    put(`/ch/${two(c)}/config/source`, c)
    put(`/ch/${two(c)}/config/name`, NAMES.split(',')[c - 1] ?? '')
    put(`/ch/${two(c)}/preamp/hpf`, 100)
  }
  DCA_NAMES.split(',').forEach((n, i) => put(`/dca/${i + 1}/config/name`, n))
  for (const bank of ['IN', 'PLAY'])
    ['AN1-8', 'AN9-16', 'A1-8', 'A9-16'].forEach((b, i) =>
      put(`/config/routing/${bank}/${i * 8 + 1}-${i * 8 + 8}`, b),
    )
  put(`${headamp(0)}/phantom`, true)
  return values
}

/** port 0 이면 빈 포트를 쓴다(테스트용). 이 컴퓨터 안에서만 접속된다. */
export async function startSim(port = 10023): Promise<Sim> {
  const values = initialValues()
  const remotes = new Map<string, { port: number; address: string; until: number }>()
  const sock = dgram.createSocket('udp4')
  const key = (r: { port: number; address: string }) => `${r.address}:${r.port}`

  const notify = (address: string, except?: string) => {
    for (const [k, r] of remotes) {
      if (r.until < Date.now()) remotes.delete(k)
      else if (k !== except) sock.send(encode(address, [values.get(address)!]), r.port, r.address)
    }
  }

  const sim: Sim = {
    port: 0,
    writes: [],
    drop: () => false,
    get: (address) => LEAVES.get(address)!.fromOsc(values.get(address)!.v as string | number),
    set(address, value) {
      values.set(address, writeLeaf(address, value))
      notify(address)
    },
    close: () => sock.close(),
  }

  sock.on('message', (buf, from) => {
    let msg
    try {
      msg = decode(buf)
    } catch {
      return // 실물처럼 깨진 메시지는 조용히 버린다
    }
    const { address, args } = msg
    if (sim.drop(address, args)) return
    const reply = (to: string, out: OscArg[]) => sock.send(encode(to, out), from.port, from.address)
    const texts = (...all: string[]) => all.map((v): OscArg => ({ t: 's', v }))

    if (address === '/info') return reply(address, texts('V2.07', 'osc-server', 'X32C', '4.06'))
    if (address === '/xinfo') return reply(address, texts('127.0.0.1', '가상 믹서', 'X32C', '4.06'))
    if (address === '/xremote') {
      if (remotes.has(key(from)) || remotes.size < REMOTE_MAX)
        remotes.set(key(from), { ...from, until: Date.now() + REMOTE_MS })
      return
    }
    if (address === '/node') {
      const line = formatNode(String(args[0]), sim.get)
      if (line) reply('node', texts(line)) // 실물도 답 주소에는 앞의 / 가 없다
      return
    }

    const current = values.get(address)
    if (!current) return
    if (args.length === 0) return reply(address, [current])
    sim.writes.push(address)
    const [v] = args
    if (typeof v !== typeof current.v) return
    values.set(address, { t: current.t, v } as OscArg)
    notify(address, key(from)) // 보낸 쪽에는 알리지 않는다
  })

  sock.bind(port, '127.0.0.1')
  await once(sock, 'listening')
  sim.port = sock.address().port
  return sim
}
