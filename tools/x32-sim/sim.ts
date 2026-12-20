// 가상 믹서: 실물 X32 Compact 대신 OSC 질문에 답한다. 소리는 나지 않는다.
import dgram from 'node:dgram'
import { once } from 'node:events'
import { decode, encode, type OscArg } from '../../apps/desktop/src/mixer/osc.ts'

export type Sim = { port: number; close: () => void }

function initialValues() {
  const values = new Map<string, OscArg>()
  for (let c = 1; c <= 32; c++) {
    const ch = `/ch/${String(c).padStart(2, '0')}`
    values.set(`${ch}/config/name`, { t: 's', v: '' })
    values.set(`${ch}/mix/on`, { t: 'i', v: 1 })
    values.set(`${ch}/mix/fader`, { t: 'f', v: 0.75 })
  }
  return values
}

/** port 0 이면 빈 포트를 쓴다(테스트용). 이 컴퓨터 안에서만 접속된다. */
export async function startSim(port = 10023): Promise<Sim> {
  const values = initialValues()
  const sock = dgram.createSocket('udp4')

  sock.on('message', (buf, from) => {
    let msg
    try {
      msg = decode(buf)
    } catch {
      return // 실물처럼 깨진 메시지는 조용히 버린다
    }
    const reply = (args: OscArg[]) => sock.send(encode(msg.address, args), from.port, from.address)

    if (msg.address === '/info')
      return reply(['V2.07', 'osc-server', 'X32C', '4.06'].map((v) => ({ t: 's', v })))

    const current = values.get(msg.address)
    if (!current) return
    if (msg.args.length === 0) return reply([current])
    const [v] = msg.args
    if (typeof v === typeof current.v) values.set(msg.address, { t: current.t, v } as OscArg)
  })

  sock.bind(port, '127.0.0.1')
  await once(sock, 'listening')
  return { port: sock.address().port, close: () => sock.close() }
}
