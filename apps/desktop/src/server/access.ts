// 원격 접속 확인: 역할별 PIN, 12시간 세션, 여러 번 틀리면 잠금. 교회 LAN 안의 주소만 받는다.
import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto'
import { networkInterfaces } from 'node:os'
import { promisify } from 'node:util'
import { PC_NAME, ROLES, type Role } from '../../../../packages/shared/mixer.ts'
import type { Db } from '../db/db.ts'

const SESSION_MS = 12 * 3600_000
const TRIES = 5
const LOCK_MS = 60_000
const MIN_DIGITS: Record<Role, number> = { admin: 6, volunteer: 4, reporter: 4 }

export type Session = { id: number; name: string; role: Role; ip: string; at: number }
type Pins = { salt: string; hash: Partial<Record<Role, string>> }

const hashPin = async (pin: string, salt: string) =>
  (await promisify(scrypt)(pin, salt, 32)) as Buffer

/** 공유기 안쪽 주소인지(사설 IPv4) */
export const isLan = (ip = '') =>
  /^(127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip)

/** 이 PC 의 주소들. 가상 어댑터는 태블릿에서 닿지 않는 일이 많아 뒤로 보낸다 */
export function lanAddresses(): string[] {
  const virtual = (name: string) => /vethernet|virtual|vmware|wsl|hyper-v|tailscale|vpn/i.test(name)
  return Object.entries(networkInterfaces())
    .toSorted(([a], [b]) => Number(virtual(a)) - Number(virtual(b)))
    .flatMap(([, list]) => list ?? [])
    .filter((a) => a.family === 'IPv4' && !a.internal && isLan(a.address))
    .map((a) => a.address)
}

export function createAccess(db: Db) {
  const pins: Pins = JSON.parse(db.getSetting('pins') ?? 'null') ?? {
    salt: randomBytes(16).toString('hex'),
    hash: {},
  }
  // shortcut: 세션은 메모리에만 있어 앱을 다시 켜면 PIN 을 다시 넣는다. 불편하면 DB 에 저장한다
  const sessions = new Map<string, Session>()
  const tries = new Map<string, { count: number; at: number }>()
  let lastId = 0

  const roleOf = async (pin: string): Promise<Role | undefined> => {
    const h = await hashPin(pin, pins.salt)
    return (Object.keys(pins.hash) as Role[]).find((r) =>
      timingSafeEqual(h, Buffer.from(pins.hash[r]!, 'hex')),
    )
  }
  const drop = (test: (s: Session) => boolean) => {
    for (const [token, s] of sessions) if (test(s)) sessions.delete(token)
  }
  const alive = (s: Session) => Date.now() - s.at < SESSION_MS

  return {
    roles: () => Object.keys(pins.hash) as Role[],
    sessions: () => [...sessions.values()].filter(alive),
    valid: (s: Session) => alive(s) && [...sessions.values()].includes(s),

    /** 빈 글이면 그 역할의 접속을 막는다. 바꾸면 그 역할로 들어온 기기는 다시 PIN 을 넣어야 한다 */
    async savePin(role: Role, pin: string) {
      if (!Object.hasOwn(ROLES, role)) throw new Error('모르는 역할입니다.')
      if (pin === '') delete pins.hash[role]
      else {
        if (typeof pin !== 'string' || !/^\d{4,12}$/.test(pin) || pin.length < MIN_DIGITS[role])
          throw new Error(`${ROLES[role]} PIN은 숫자 ${MIN_DIGITS[role]}–12자리로 정해 주세요.`)
        const used = await roleOf(pin)
        if (used && used !== role) throw new Error(`${ROLES[used]}와 다른 PIN을 써 주세요.`)
        pins.hash[role] = (await hashPin(pin, pins.salt)).toString('hex')
      }
      db.setSetting('pins', JSON.stringify(pins))
      drop((s) => s.role === role)
    },

    async login(ip: string, rawName: unknown, pin: unknown) {
      const name = String(rawName ?? '')
        .trim()
        .slice(0, 20)
      if (!name) throw new Error('누구인지 알 수 있게 이름을 적어 주세요.')
      for (const [from, t] of tries) if (Date.now() - t.at >= LOCK_MS) tries.delete(from)
      const t = tries.get(ip) ?? { count: 0, at: 0 }
      if (t.count >= TRIES) throw new Error('PIN을 여러 번 틀렸습니다. 1분 뒤에 다시 해 주세요.')
      // 여러 개를 한꺼번에 보내도 세도록 확인하기 전에 먼저 센다
      t.count++
      t.at = Date.now()
      tries.set(ip, t)
      const role = await roleOf(String(pin ?? '').slice(0, 12))
      if (!role) throw new Error('PIN이 맞지 않습니다.')
      // 맞힌 이번 것만 뺀다
      t.count--

      drop((s) => !alive(s))
      // 기록에서 누가 했는지 헷갈리지 않게 같은 이름에는 번호를 붙인다
      const used = [PC_NAME, ...[...sessions.values()].map((s) => s.name)]
      let unique = name
      for (let n = 2; used.includes(unique); n++) unique = `${name} ${n}`
      const token = randomBytes(32).toString('base64url')
      const session: Session = { id: ++lastId, name: unique, role, ip, at: Date.now() }
      sessions.set(token, session)
      return { token, session }
    },
    resume(token: unknown): Session | undefined {
      const s = sessions.get(String(token))
      return s && alive(s) ? s : undefined
    },
    kick: (id: number) => drop((s) => s.id === id),
  }
}
