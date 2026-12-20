import dgram from 'node:dgram'
import { networkInterfaces } from 'node:os'
import type { MixerInfo } from '../../../../packages/shared/mixer.ts'
import { decode, encode } from './osc.ts'

const lanAddresses = () =>
  Object.values(networkInterfaces())
    .flatMap((list) => list ?? [])
    .filter((i) => i.family === 'IPv4' && !i.internal)
    .map((i) => i.address)

/** 랜카드마다 /xinfo 를 모두에게 보내 믹서를 찾는다(유선과 Wi-Fi 가 다른 망이어도 찾도록) */
export async function discover({
  from = lanAddresses(),
  to = '255.255.255.255',
  port = 10023,
  ms = 1500,
} = {}): Promise<MixerInfo[]> {
  const found = new Map<string, MixerInfo>()
  const socks = from.map((address) => {
    const sock = dgram.createSocket('udp4')
    sock.on('error', () => {}) // 쓸 수 없는 랜카드는 건너뛴다
    sock.on('message', (buf, r) => {
      try {
        const { address: what, args } = decode(buf)
        if (what !== '/xinfo' || args.length < 4) return
        // 믹서가 적어 보낸 주소보다 실제로 답이 온 주소를 믿는다
        const [, name, model, firmware] = args.map(String)
        found.set(r.address, { ip: r.address, name, model, firmware })
      } catch {
        // 믹서가 아닌 장비의 답
      }
    })
    sock.bind(0, address, () => {
      sock.setBroadcast(true)
      for (const wait of [0, ms / 3])
        setTimeout(() => sock.send(encode('/xinfo'), port, to, () => {}), wait)
    })
    return sock
  })
  await new Promise((r) => setTimeout(r, ms))
  for (const s of socks) s.close()
  return [...found.values()]
}
