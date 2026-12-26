// 예배 모드를 켜고 끈다. 상단 버튼과 시간표 두 가지로 바뀌고, 앱을 껐다 켜도 이어진다.
import { two, type Slot } from '../../../../packages/shared/mixer.ts'
import type { Db } from '../db/db.ts'
import type { ChangeEngine } from '../engine/engine.ts'

/** 지금 들어 있는 시간표 칸. 끝나는 시각을 늦춰도 같은 칸으로 보도록 시작 시각으로만 구분한다 */
export function slotKey(slots: Slot[], now: Date): string {
  const time = `${two(now.getHours())}:${two(now.getMinutes())}`
  const slot = slots.find((s) => s.day === now.getDay() && s.start <= time && time < s.end)
  return slot ? `${now.toDateString()} ${slot.start}` : ''
}

type State = { on: boolean; slot: string; since: number }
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
    this.#state = JSON.parse(deps.db.getSetting('service') ?? 'null') ?? {
      on: false,
      slot: '',
      since: 0,
    }
    deps.engine.service = this.#state.on
  }

  set(on: boolean, now = Date.now()) {
    const { on: before, since } = this.#state
    if (on === before) return
    this.#save({ on, since: now })
    this.#d.engine.service = on
    if (on)
      try {
        this.#d.engine.takeSnapshot('예배 모드를 켤 때', true)
      } catch {
        // 믹서가 아직 연결되지 않았어도 예배 모드는 켜져야 한다
      }
    this.#d.onChange(on, on ? now : since)
  }

  /** 시간표 칸이 바뀔 때만 켜고 끈다. 그래서 예배 중에 관리자가 끄면 꺼진 채로 있다 */
  tick(now = new Date()) {
    if (this.#unsaved) this.#save({})
    const slot = slotKey(this.#d.slots(), now)
    if (slot === this.#state.slot) return
    if (this.#state.slot) this.set(false, now.getTime())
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
