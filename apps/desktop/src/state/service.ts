// 예배 모드를 켜고 끈다. 상단 버튼과 시간표 두 가지로 바뀌고, 앱을 껐다 켜도 이어진다.
import { two, type Slot } from '../../../../packages/shared/mixer.ts'
import type { Db } from '../db/db.ts'
import type { ChangeEngine } from '../engine/engine.ts'

/** 손으로 켜고 잊은 예배 모드는 이만큼 뒤에 끈다 */
const HAND_MS = 6 * 3600_000
/** 예배가 시작될 때 이보다 오래 켜져 있었으면 앞의 일로 보고 새로 시작한다 */
const OLD_MS = 3 * 3600_000
const SOON_MS = 5 * 60_000
const MORE_MS = 15 * 60_000

/** 지금 들어 있는 시간표 칸. 끝나는 시각을 늦춰도 같은 칸으로 보도록 시작 시각으로만 구분한다 */
const slotAt = (slots: Slot[], now: Date) => {
  const time = `${two(now.getHours())}:${two(now.getMinutes())}`
  return slots.find((s) => s.day === now.getDay() && s.start <= time && time < s.end)
}
export function slotKey(slots: Slot[], now: Date): string {
  const slot = slotAt(slots, now)
  return slot ? `${now.toDateString()} ${slot.start}` : ''
}

/** until: 「15분 더」로 늦춘 끝. 0이면 늦추지 않음 */
type State = { on: boolean; slot: string; since: number; until: number }
type Deps = {
  db: Db
  engine: ChangeEngine
  slots: () => Slot[]
  /** since 는 예배 모드를 켠 때 */
  onChange: (on: boolean, since: number) => void
}

export class ServiceMode {
  #d: Deps
  #state: State
  /** 디스크가 가득 차는 등으로 저장하지 못했다. 다음 tick 에 다시 한다 */
  #unsaved = false

  constructor(deps: Deps) {
    this.#d = deps
    const saved = JSON.parse(deps.db.getSetting('service') ?? 'null')
    this.#state = { on: false, slot: '', since: 0, until: 0, ...saved }
    deps.engine.service = this.#state.on
  }

  set(on: boolean, now = Date.now()) {
    const { on: before, since } = this.#state
    if (on === before) return
    this.#save({ on, since: now, until: 0 })
    this.#d.engine.service = on
    if (on)
      try {
        this.#d.engine.takeSnapshot('예배 모드를 켤 때', true)
      } catch {
        // 믹서가 아직 연결되지 않았어도 예배 모드는 켜져야 한다
      }
    this.#d.onChange(on, on ? now : since)
  }

  /** 저절로 꺼질 때 */
  #ends(now: Date): number {
    const { slot, since, until } = this.#state
    const end = slotAt(this.#d.slots(), now)?.end.split(':').map(Number)
    if (end) return Math.max(new Date(now).setHours(end[0], end[1], 0, 0), until)
    return slot ? until : Math.max(since + HAND_MS, until)
  }
  /** 곧 저절로 꺼지는지 */
  ending = (now = new Date()) => this.#state.on && this.#ends(now) - now.getTime() <= SOON_MS
  extend(now = new Date()) {
    if (!this.#state.on) throw new Error('예배 모드가 이미 꺼져 있습니다.')
    this.#save({ until: this.#ends(now) + MORE_MS })
  }

  /** 시간표 칸이 바뀔 때 켜고 끈다. 그래서 예배 중에 관리자가 끄면 꺼진 채로 있다 */
  tick(now = new Date()) {
    if (this.#unsaved) this.#save({})
    const slot = slotKey(this.#d.slots(), now)
    const { on, slot: before, since } = this.#state
    // 칸이 끝났거나 손으로 켠 것이면 늦춘 끝까지 기다린다
    if (on && !slot && now.getTime() < this.#ends(now)) return
    if (slot === before) return void (slot || this.set(false, now.getTime()))
    if (before || now.getTime() - since >= OLD_MS) this.set(false, now.getTime())
    this.#save({ slot })
    if (slot) this.set(true, now.getTime())
  }

  #save(patch: Partial<State>) {
    this.#state = { ...this.#state, ...patch }
    // 저장하지 못해도 예배 모드는 켜지고 꺼져야 한다
    try {
      this.#d.db.setSetting('service', JSON.stringify(this.#state))
      this.#unsaved = false
    } catch {
      this.#unsaved = true
    }
  }
}
