// 사람이 정하는 설정: 채널 맵, 안전 한도, 예배 시간표, 프리셋. 밖에서 온 값은 여기서 검사한 뒤에만 저장한다.
import {
  busPair,
  CHURCH_SYMPTOMS_MAX,
  DEFAULT_LIMITS,
  GEAR_MAX,
  headampUsers,
  membersOf,
  SAY_MAX,
  SCENE_MAX,
  SCOPES,
  TODO_MAX,
  two,
  type Church,
  type Limits,
  type Preset,
  type Scope,
  type Slot,
  type StripInfo,
  type Value,
  type Values,
} from '../../../../packages/shared/mixer.ts'
import type { Db } from '../db/db.ts'
import { canSave } from '../engine/engine.ts'
import { kindOf } from '../engine/rules.ts'
import { normalize } from '../mixer/params.ts'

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

const NO_CHURCH: Church = { gear: '', symptoms: [] }
function checkChurch(c: Church): Church {
  const list = c?.symptoms
  if (typeof c?.gear !== 'string' || !Array.isArray(list) || list.length > CHURCH_SYMPTOMS_MAX)
    throw new Error(`증상 사전은 ${CHURCH_SYMPTOMS_MAX}개까지 적을 수 있습니다.`)
  const text = (v: unknown, max: number) =>
    String(v ?? '')
      .trim()
      .slice(0, max)
  const symptoms = list
    .map((s) => ({ say: text(s?.say, SAY_MAX), todo: text(s?.todo, TODO_MAX) }))
    .filter((s) => s.say || s.todo)
  if (!symptoms.every((s) => s.say && s.todo))
    throw new Error('증상 사전은 증상과 할 일을 모두 적어 주세요.')
  return { gear: text(c.gear, GEAR_MAX), symptoms }
}

function checkSlots(slots: Slot[]): Slot[] {
  if (!Array.isArray(slots) || slots.length > 50) throw new Error('시간표가 맞지 않습니다.')
  return slots.map((s) => {
    const time = /^([01]\d|2[0-3]):[0-5]\d$/
    if (![0, 1, 2, 3, 4, 5, 6].includes(s?.day) || !time.test(s.start) || !time.test(s.end))
      throw new Error('요일과 시각을 모두 골라 주세요.')
    if (s.start >= s.end)
      throw new Error(
        '끝나는 시각은 시작보다 늦어야 합니다. 자정을 넘기는 예배는 버튼으로 켜 주세요.',
      )
    const scene = Number.isInteger(s.scene) && s.scene! >= 0 && s.scene! <= SCENE_MAX && s.scene
    return {
      ...{ day: s.day, start: s.start, end: s.end, name: String(s.name ?? '').slice(0, 60) },
      ...(scene !== false && { scene }),
    }
  })
}

type SavedPreset = Omit<Preset, 'id'> & { data: Values }
const scopeOf = (address: string): Scope => {
  if (/^\/ch\/\d\d\/mix\/\d\d\//.test(address)) return 'monitor'
  const kind = kindOf(address)!
  // 이름과 색은 「전체」에만 담는다
  if (kind === 'name' || kind === 'color') return 'all'
  const tone = [
    ...['gain', 'eqGain', 'eqShape', 'hpf', 'hpon', 'gateOn', 'gateThr', 'gateShape'],
    ...['dynOn', 'dynThr', 'dynShape', 'makeup', 'copyOnly'],
  ]
  return tone.includes(kind) ? 'tone' : 'mix'
}
function checkPreset(p: SavedPreset): SavedPreset {
  const name = String(p?.name ?? '')
    .trim()
    .slice(0, 60)
  if (!name) throw new Error('프리셋 이름을 적어 주세요.')
  if (!Object.hasOwn(SCOPES, String(p.scope))) throw new Error('프리셋 범위를 골라 주세요.')
  const all = Object.entries(p.data ?? {})
  if (!all.length || !all.every(([a, v]) => canSave(a) && normalize(a, v) !== undefined))
    throw new Error('프리셋 내용이 맞지 않습니다.')
  const data = all.filter(([a]) => p.scope === 'all' || scopeOf(a) === p.scope)
  return { at: Number(p.at) || 0, name, scope: p.scope, data: Object.fromEntries(data) }
}

export function config({ sql, getSetting, setSetting }: Db) {
  let limits: Limits = DEFAULT_LIMITS
  let strips: StripInfo[] = []
  let guarded: string[] = []
  let slots: Slot[] = []
  let church = NO_CHURCH
  const load = () => {
    limits = JSON.parse(getSetting('limits') ?? 'null') ?? DEFAULT_LIMITS
    slots = JSON.parse(getSetting('slots') ?? '[]')
    church = JSON.parse(getSetting('church') ?? 'null') ?? NO_CHURCH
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
  const putPreset = sql.prepare(
    `INSERT INTO presets (at, name, scope, data) VALUES (?, ?, ?, ?)
     ON CONFLICT (name) DO UPDATE SET at = excluded.at, scope = excluded.scope, data = excluded.data`,
  )
  const storePreset = (p: SavedPreset) =>
    void putPreset.run(p.at, p.name, p.scope, JSON.stringify(p.data))

  return {
    limits: () => limits,
    strips: () => strips,
    slots: () => slots,
    church: () => church,
    saveChurch(next: Church) {
      setSetting('church', JSON.stringify(checkChurch(next)))
      load()
    },
    saveSlots(next: Slot[]) {
      setSetting('slots', JSON.stringify(checkSlots(next)))
      load()
    },
    presets: () =>
      sql.prepare('SELECT id, at, name, scope FROM presets ORDER BY name').all() as Preset[],
    preset(id: number): { name: string; data: Values } {
      const row = sql.prepare('SELECT name, data FROM presets WHERE id = ?').get(id)
      if (!row) throw new Error('프리셋을 찾을 수 없습니다.')
      return { name: String(row.name), data: JSON.parse(String(row.data)) }
    },
    savePreset: (name: string, scope: Scope, data: Values) =>
      storePreset(checkPreset({ at: Date.now(), name, scope, data })),
    deletePreset: (id: number) => void sql.prepare('DELETE FROM presets WHERE id = ?').run(id),
    /**
     * 입력 게인은 채널이 아니라 마이크 입력에 달려 있어, 그 입력을 쓰는 채널을 찾아 본다.
     * group 이면 DCA·뮤트 그룹에 묶인 채널도 본다. 사람은 급히 묶음을 꺼야 하므로 AI 제안에만 쓴다
     */
    isProtected(address: string, values?: Map<string, Value>, group = false) {
      if (!guarded.length) return false
      const id = address.split('/').slice(1, 3).join('/')
      if (guarded.includes(id)) return true
      const [, head] = address.match(/^\/headamp\/(\d{3})/) ?? []
      const [, dca, mute] = address.match(/^\/dca\/(\d)|^\/config\/mute\/(\d)/) ?? []
      if (!head && !dca && !mute && !id.startsWith('bus')) return false
      const all = Object.fromEntries(values ?? [])
      if (head) return headampUsers(all, Number(head)).some((c) => guarded.includes(`ch/${two(c)}`))
      if (dca || mute)
        return (
          group &&
          membersOf(all, dca ? 'dca' : 'mute', Number(dca ?? mute)).some((c) => guarded.includes(c))
        )
      return guarded.includes(busPair(all, id) ?? '')
    },
    saveStrip(info: StripInfo) {
      store(checkStrip(info))
      load()
    },
    saveLimits(next: Limits) {
      setSetting('limits', JSON.stringify(checkLimits(next)))
      load()
    },
    exportAll() {
      const presets = sql
        .prepare('SELECT at, name, scope, data FROM presets ORDER BY name')
        .all()
        .map((p) => ({ ...p, data: JSON.parse(String(p.data)) }))
      return JSON.stringify(
        { app: 'sorijigi', version: 1, limits, strips, slots, church, presets },
        null,
        2,
      )
    },
    importAll(json: string) {
      let data
      try {
        data = JSON.parse(json)
      } catch {
        data = undefined
      }
      if (data?.app !== 'sorijigi' || !(Array.isArray(data.strips) || data.church))
        throw new Error('소리지기 설정 파일이 아닙니다.')
      // 하나라도 잘못되면 아무것도 바꾸지 않도록 먼저 모두 검사한다
      const nextLimits = data.limits && checkLimits(data.limits)
      const nextStrips: StripInfo[] | undefined = data.strips?.map(checkStrip)
      // 옛 파일에는 시간표와 프리셋이, 채널 맵이나 장비만 만든 파일에는 나머지가 없다. 그때는 지금 것을 그대로 둔다
      const nextSlots = data.slots && checkSlots(data.slots)
      const nextChurch = data.church && checkChurch(data.church)
      const nextPresets: SavedPreset[] | undefined = data.presets?.map(checkPreset)
      sql.exec('BEGIN')
      try {
        if (nextStrips) {
          sql.exec('DELETE FROM strips')
          nextStrips.forEach(store)
        }
        if (nextChurch) setSetting('church', JSON.stringify(nextChurch))
        if (nextLimits) setSetting('limits', JSON.stringify(nextLimits))
        if (nextSlots) setSetting('slots', JSON.stringify(nextSlots))
        if (nextPresets) {
          sql.exec('DELETE FROM presets')
          nextPresets.forEach(storePreset)
        }
        sql.exec('COMMIT')
      } catch (e) {
        sql.exec('ROLLBACK')
        throw e
      }
      load()
    },
  }
}
