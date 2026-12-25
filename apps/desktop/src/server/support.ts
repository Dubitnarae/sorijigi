// 원격 지원의 부품: 일회용 열쇠, 이름 가리기, Cloudflare 임시 터널.
import { spawn } from 'node:child_process'
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { SUPPORT_NAME } from '../../../../packages/shared/mixer.ts'

const OPEN_MS = 45_000
const SAID_MAX = 8000

export type Tunnel = { url: string; close: () => void }
/** 이 PC 의 포트를 인터넷 주소로 잇는다. 이은 뒤에 끊기면 onLost */
export type OpenTunnel = (port: number, onLost: () => void) => Promise<Tunnel>

const digest = (text: unknown) => createHash('sha256').update(String(text)).digest()
export function supportKey() {
  const text = randomBytes(32).toString('base64url')
  return { text, ok: (given: unknown) => timingSafeEqual(digest(given), digest(text)) }
}

/** 프로그램이나 사람이 쓴 글이 든 칸 */
const PROSE = new Set(['text', 'title', 'reason', 'effect', 'label', 'say', 'error', 'ai', 'scene'])
/** 채널 이름·자리·메모와 사람 이름을 뺀다. 글 속에 나오는 이름도 지운다 */
export function mask<T>(value: T, names: string[]): T {
  // 숫자뿐인 이름을 지우면 글 속의 값까지 사라진다
  const known = [...new Set(names.map((n) => n.trim()))]
    .filter((n) => n && !/^\d+$/.test(n))
    .toSorted((a, b) => b.length - a.length)
  const clean = (text: string) => known.reduce((t, n) => t.replaceAll(n, '○○'), text)
  const walk = (v: unknown, key = ''): unknown => {
    if (typeof v === 'string') return PROSE.has(key) ? clean(v) : v
    if (Array.isArray(v)) return v.map((x) => walk(x, key === 'choices' ? 'text' : key))
    if (!v || typeof v !== 'object') return v
    // 채널 맵 한 줄(StripInfo)
    const strip = 'place' in v && 'memo' in v
    const held = 't' in v && v.t === 'held'
    return Object.fromEntries(
      Object.entries(v).map(([k, x]) => {
        if (k.endsWith('/config/name') || k === 'note' || k === 'next') return [k, '']
        if (strip && ['name', 'place', 'memo'].includes(k)) return [k, '']
        const person = k === 'who' || k === 'by' || (held && k === 'name')
        if (person && typeof x === 'string') return [k, x && x !== SUPPORT_NAME ? '교회' : x]
        return [k, walk(x, k)]
      }),
    )
  }
  return walk(value) as T
}

/** 설치 파일에 같이 넣은 cloudflared 로 여는 터널. 계정이 없어도 되고 닫으면 주소가 사라진다 */
export const tunnelWith =
  (exe: string): OpenTunnel =>
  (port, onLost) =>
    new Promise((done, fail) => {
      const child = spawn(exe, ['tunnel', '--no-autoupdate', '--url', `http://127.0.0.1:${port}`], {
        windowsHide: true,
        stdio: ['ignore', 'ignore', 'pipe'],
      })
      let said = ''
      let url = ''
      let open = false
      const kill = () => void child.kill()
      // 여는 도중에 프로그램을 꺼도 혼자 남지 않게 한다
      process.once('exit', kill)
      child.once('close', () => process.off('exit', kill))
      const stop = (why: string) => {
        clearTimeout(timer)
        kill()
        if (open) return onLost()
        fail(
          new Error(
            `원격 지원을 열지 못했습니다. 인터넷 연결을 확인하고 다시 눌러 주세요. 계속 안 되면 문제 기록을 파일로 저장해 보내 주세요. (${why})`,
          ),
        )
      }
      const timer = setTimeout(() => stop(`시간 초과 ${said.slice(-200)}`), OPEN_MS)
      child.on('error', (e) => stop(e.message))
      child.on('exit', (code) => stop(`종료 ${code} ${said.slice(-200)}`))
      child.stderr.setEncoding('utf8')
      child.stderr.on('data', (text: string) => {
        if (open) return
        said = (said + text).slice(-SAID_MAX)
        // api. 는 주소를 받아 오는 곳이다
        url ||= said.match(/https:\/\/(?!api\.)[a-z0-9-]+\.trycloudflare\.com/)?.[0] ?? ''
        if (!url || !said.includes('Registered tunnel connection')) return
        open = true
        clearTimeout(timer)
        done({
          url,
          close() {
            child.removeAllListeners('exit')
            kill()
          },
        })
      })
    })
