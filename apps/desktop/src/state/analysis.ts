// 미터 분석: 최근 값을 모아 두고 요약, 클리핑, 하울링 의심을 알려 준다. 소리 자체는 다루지 않는다.
import type { Alert, MeterFrame, MeterSummary } from '../../../../packages/shared/mixer.ts'
import { bandHz, SILENT_DB, type Frame } from '../mixer/meters.ts'

const KEEP_MS = 30_000
const CLIP_DB = -0.5
const NO_SIGNAL_DB = -60
const CLIP_HOLD_MS = 3000

// 하울링: 좁은 봉우리가 같은 자리에서 1초 이상 줄지 않고 버티는 것
const PEAK_OVER_DB = 15 // 주변보다 이만큼 튀어나와야 봉우리
const PEAK_MIN_DB = -55
const RING_MS = 1000
const HOLD_MS = 300 // 드럼 같은 소리에 묻혀 봉우리로 안 보여도 이만큼은 이어진 것으로 본다
const BROADCAST_MS = 10_000
const RTA_MS = 5000

type Peak = { since: number; last: number; level: number }

class Ring {
  #at: number[] = []
  #db: number[] = []
  add(at: number, db: number) {
    this.#at.push(at)
    this.#db.push(db)
    // 하나씩 앞에서 빼면 느리므로 충분히 쌓였을 때 한꺼번에 자른다
    if (this.#at[0] < at - KEEP_MS * 1.5) {
      const from = this.#at.findIndex((t) => t >= at - KEEP_MS)
      this.#at = this.#at.slice(from)
      this.#db = this.#db.slice(from)
    }
  }
  since(at: number): number[] {
    let i = this.#at.length
    while (i > 0 && this.#at[i - 1] >= at) i--
    return this.#db.slice(i)
  }
}

export class Analysis {
  #rings = new Map<string, Ring>()
  #rta: { at: number; bands: number[] }[] = []
  /** 봉우리가 처음 보인 때와 마지막으로 보인 때, 가장 컸던 크기(RTA 칸 번호마다) */
  #peaks = new Map<number, Peak>()
  #latest: MeterFrame = { ch: [], bus: [], mtx: [], main: [] }
  #now: () => number

  constructor(now: () => number = () => performance.now()) {
    this.#now = now
  }

  add(frame: Frame) {
    const at = this.#now()
    if (frame.kind === 'rta') return this.#addRta(at, frame.bands)
    const { kind: _, ...groups } = frame
    for (const [name, levels] of Object.entries(groups)) {
      this.#latest[name as keyof MeterFrame] = levels
      levels.forEach((db, i) => {
        const id = `${name}/${i + 1}`
        if (!this.#rings.has(id)) this.#rings.set(id, new Ring())
        this.#rings.get(id)!.add(at, db)
      })
    }
  }

  latest(): MeterFrame {
    return this.#latest
  }

  /** 최근 ms 동안의 요약. id 는 ch/1, bus/3, main/1 */
  summary(id: string, ms = 5000): MeterSummary | undefined {
    const list = this.#rings.get(id)?.since(this.#now() - ms)
    if (!list?.length) return
    const peak = Math.max(...list)
    const power = list.reduce((sum, db) => sum + 10 ** (db / 10), 0) / list.length
    return {
      peak,
      average: Math.max(SILENT_DB, 10 * Math.log10(power)),
      // 이어진 클리핑은 한 번으로 센다
      clips: list.filter((db, i) => db >= CLIP_DB && !(list[i - 1] >= CLIP_DB)).length,
      noSignal: peak < NO_SIGNAL_DB,
    }
  }

  clipping(id: string): boolean {
    return (this.summary(id, CLIP_HOLD_MS)?.clips ?? 0) > 0
  }

  #addRta(at: number, bands: number[]) {
    this.#rta = [...this.#rta.filter((r) => r.at >= at - RTA_MS), { at, bands }]
    const seen = new Map<number, Peak>()
    for (let i = 2; i < bands.length - 2; i++) {
      const db = bands[i]
      if (db < PEAK_MIN_DB || db < bands[i - 1] || db < bands[i + 1]) continue
      // 바로 옆 칸은 봉우리의 일부이므로 빼고 주변 평균과 견준다
      const near = [-6, -5, -4, -3, 3, 4, 5, 6]
        .map((d) => bands[i + d])
        .filter((v) => v !== undefined)
      if (db - near.reduce((a, b) => a + b, 0) / near.length < PEAK_OVER_DB) continue
      const before = [i, i - 1, i + 1].map((k) => this.#peaks.get(k)).find(Boolean)
      // 악기 음은 울린 뒤 작아지지만 하울링은 버티거나 커진다
      const steady = before && db >= before.level - 3
      seen.set(
        i,
        steady
          ? { since: before.since, last: at, level: Math.max(before.level, db) }
          : { since: at, last: at, level: db },
      )
    }
    // 큰 소리에 묻힌 것이면 그 칸은 그대로 크다. 끊긴 음이면 조용해지므로 잇지 않는다
    for (const [i, p] of this.#peaks) {
      const around = [i - 1, i, i + 1]
      if (at - p.last > HOLD_MS || around.some((k) => seen.has(k))) continue
      if (Math.max(...around.map((k) => bands[k])) >= p.level - 3) seen.set(i, p)
    }
    this.#peaks = seen
  }

  /** 하울링 의심: 주파수와 이어진 시간 */
  feedback(): { hz: number; seconds: number; db: number }[] {
    const at = this.#now()
    const last = this.#rta.at(-1)
    if (!last || at - last.at > 1000) return []
    return [...this.#peaks]
      .filter(([, p]) => last.at - p.since >= RING_MS)
      .map(([i, p]) => ({
        hz: Math.round(bandHz(i)),
        seconds: (last.at - p.since) / 1000,
        db: last.bands[i],
      }))
  }

  /** 대역마다 평균 dB. 어느 쪽 소리가 많은지 견주는 용도 */
  spectrum(): Record<string, number> | undefined {
    // 채널 점검 동안에는 새 값이 오지 않는다. 옛것을 지금 소리로 알려 주지 않는다
    if (this.#now() - (this.#rta.at(-1)?.at ?? -Infinity) > RTA_MS) return
    const ranges: [string, number, number][] = [
      ['저음 20–100 Hz', 20, 100],
      ['중저음 100–300 Hz', 100, 300],
      ['중음 300 Hz–2 kHz', 300, 2000],
      ['중고음 2–5 kHz', 2000, 5000],
      ['고음 5–20 kHz', 5000, 20001],
    ]
    return Object.fromEntries(
      ranges.map(([name, lo, hi]) => {
        const power = this.#rta.flatMap((r) =>
          r.bands.filter((_, i) => bandHz(i) >= lo && bandHz(i) < hi).map((db) => 10 ** (db / 10)),
        )
        return [name, Math.round(10 * Math.log10(power.reduce((a, b) => a + b, 0) / power.length))]
      }),
    )
  }

  /** 화면에 띄울 경고. broadcast 는 방송 송출로 표시한 버스(bus/3 또는 mtx/1) */
  alerts(broadcast: string[]): Alert[] {
    const out: Alert[] = this.feedback().map((f) => ({
      kind: 'feedback',
      text: `삐 소리(하울링) 의심: ${f.hz} Hz 근처`,
    }))
    for (let c = 1; c <= 32; c++)
      if (this.clipping(`ch/${c}`))
        out.push({ kind: 'clip', ch: c, text: '입력이 너무 커서 찌그러집니다' })
    const mainOn = this.summary('main/1', BROADCAST_MS)
    for (const id of broadcast) {
      const s = this.summary(id, BROADCAST_MS)
      if (!s || !mainOn) continue
      if (s.noSignal && mainOn.average > -40)
        out.push({ kind: 'broadcast', text: '방송으로 소리가 나가지 않습니다' })
      else if (s.clips) out.push({ kind: 'broadcast', text: '방송 소리가 너무 커서 찌그러집니다' })
    }
    return out
  }
}
