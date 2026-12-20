// 사람이 정하는 설정: 채널 맵과 안전 한도. 밖에서 온 값은 여기서 검사한 뒤에만 저장한다.
import {
  DEFAULT_LIMITS,
  headampOf,
  type Limits,
  type StripInfo,
  type Value,
} from '../../../../packages/shared/mixer.ts'
import type { Db } from '../db/db.ts'

const STRIP_ID = /^(ch\/(0[1-9]|[12]\d|3[0-2])|bus\/(0[1-9]|1[0-6])|mtx\/0[1-6]|dca\/[1-8])$/

function checkStrip(s: StripInfo): StripInfo {
  if (!STRIP_ID.test(s?.id)) throw new Error('채널 번호가 맞지 않습니다.')
  const text = (v: unknown) => String(v ?? '').slice(0, 200)
  return {
    id: s.id,
    name: text(s.name),
    kind: text(s.kind),
    grp: text(s.grp),
    place: text(s.place),
    protected: s.protected === true,
    memo: text(s.memo),
  }
}

function checkLimits(limits: Limits): Limits {
  const out = structuredClone(DEFAULT_LIMITS)
  for (const key of Object.keys(out) as (keyof Limits)[]) {
    const pair = limits?.[key]
    if (!Array.isArray(pair) || pair.length !== 2) throw new Error('한도 값이 빠져 있습니다.')
    for (const v of pair)
      if (typeof v !== 'number' || !(v >= 0.5 && v <= 20))
        throw new Error('한도는 0.5–20 dB 사이여야 합니다.')
    if (pair[1] > pair[0]) throw new Error('예배 모드 한도는 평상시보다 클 수 없습니다.')
    out[key] = [pair[0], pair[1]]
  }
  return out
}

export function config({ sql, getSetting, setSetting }: Db) {
  let limits: Limits = DEFAULT_LIMITS
  let strips: StripInfo[] = []
  let guarded: string[] = []
  const load = () => {
    limits = JSON.parse(getSetting('limits') ?? 'null') ?? DEFAULT_LIMITS
    strips = sql
      .prepare('SELECT * FROM strips ORDER BY id')
      .all()
      .map((r) => ({ ...r, protected: r.protected === 1 }) as unknown as StripInfo)
    guarded = strips.filter((s) => s.protected).map((s) => s.id)
  }
  load()
  const put = sql.prepare('INSERT OR REPLACE INTO strips VALUES (?, ?, ?, ?, ?, ?, ?)')
  const store = (s: StripInfo) =>
    void put.run(s.id, s.name, s.kind, s.grp, s.place, s.protected ? 1 : 0, s.memo)

  return {
    limits: () => limits,
    strips: () => strips,
    /** 입력 게인은 채널이 아니라 마이크 입력에 달려 있어, 그 입력을 쓰는 채널을 찾아 본다 */
    isProtected(address: string, values?: Map<string, Value>) {
      if (!guarded.length) return false
      const head = address.match(/^\/headamp\/(\d{3})/)
      if (!head) return guarded.includes(address.split('/').slice(1, 3).join('/'))
      const now = Object.fromEntries(values ?? [])
      return guarded.some(
        (id) => id.startsWith('ch/') && headampOf(now, Number(id.slice(3))) === Number(head[1]),
      )
    },
    saveStrip(info: StripInfo) {
      store(checkStrip(info))
      load()
    },
    saveLimits(next: Limits) {
      setSetting('limits', JSON.stringify(checkLimits(next)))
      load()
    },
    exportAll: () => JSON.stringify({ app: 'sorijigi', version: 1, limits, strips }, null, 2),
    importAll(json: string) {
      let data
      try {
        data = JSON.parse(json)
      } catch {
        data = undefined
      }
      if (data?.app !== 'sorijigi' || !Array.isArray(data.strips))
        throw new Error('소리지기 설정 파일이 아닙니다.')
      // 하나라도 잘못되면 아무것도 바꾸지 않도록 먼저 모두 검사한다
      const nextLimits = checkLimits(data.limits)
      const nextStrips: StripInfo[] = data.strips.map(checkStrip)
      sql.exec('BEGIN')
      try {
        sql.exec('DELETE FROM strips')
        nextStrips.forEach(store)
        setSetting('limits', JSON.stringify(nextLimits))
        sql.exec('COMMIT')
      } catch (e) {
        sql.exec('ROLLBACK')
        throw e
      }
      load()
    },
  }
}
