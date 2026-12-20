// 앱과 화면이 함께 쓰는 믹서 상태 형식. 주소는 X32 의 OSC 주소 그대로, 값은 사람이 읽는 단위(dB·Hz·켜짐).

export type Value = string | number | boolean
export type Values = Record<string, Value>

/** 페이더가 맨 아래(-∞)일 때의 dB. JSON 에 -Infinity 를 담을 수 없어 이 값을 쓴다 */
export const OFF_DB = -90

export type MixerInfo = { ip: string; name: string; model: string; firmware: string }
export type MixerStatus = {
  phase: 'offline' | 'syncing' | 'ready'
  host: string
  /** 전체 읽기 진행률 0–1 */
  progress: number
  model: string
  firmware: string
  /** 여러 번 물어도 답이 없던 묶음 */
  missing: string[]
}

/** 서버 → 화면 */
export type ServerMessage =
  | { t: 'state'; status: MixerStatus | null; values: Values }
  | { t: 'delta'; status?: MixerStatus; values?: Values }
  | { t: 'found'; mixers: MixerInfo[] }
  | { t: 'error'; text: string }
/** 화면 → 서버 */
export type ClientMessage = { t: 'connect'; host: string } | { t: 'search' }

export const two = (n: number) => String(n).padStart(2, '0')
export const chan = (n: number) => `/ch/${two(n)}`

const BLOCKS = ['1-8', '9-16', '17-24', '25-32']

/** 채널에 물린 실제 마이크 입력(헤드앰프 0–127). 본체 0–31, AES50 A 32–79, AES50 B 80–127. 없으면 undefined */
export function headampOf(values: Values, ch: number): number | undefined {
  const source = values[`${chan(ch)}/config/source`]
  if (typeof source !== 'number' || source < 1 || source > 32) return
  const bank = values['/config/routing/routswitch'] === 'PLAY' ? 'PLAY' : 'IN'
  const block = values[`/config/routing/${bank}/${BLOCKS[Math.floor((source - 1) / 8)]}`]
  const m = String(block).match(/^(AN|A|B|UIN)(\d+)-/)
  if (!m) return
  const slot = Number(m[2]) - 1 + ((source - 1) % 8)
  if (m[1] !== 'UIN') return { AN: 0, A: 32, B: 80 }[m[1] as 'AN' | 'A' | 'B'] + slot
  // 사용자 지정 라우팅: 1–128 이 헤드앰프 0–127, 0 은 꺼짐, 그 위는 카드·AUX
  const user = values[`/config/userrout/in/${two(slot + 1)}`]
  return typeof user === 'number' && user >= 1 && user <= 128 ? user - 1 : undefined
}
export const headamp = (n: number) => `/headamp/${String(n).padStart(3, '0')}`
