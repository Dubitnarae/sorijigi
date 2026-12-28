// 채널 점검: 믹서의 분석기(RTA)로 목소리 마이크를 하나씩 듣고 거슬리는 소리를 찾는다.
// 소리는 바꾸지 않는다. 바뀌는 것은 분석기가 듣는 곳뿐이고, 끝나면 처음 것으로 되돌린다.
import type {
  Issue,
  MixerStatus,
  Sweep,
  SweepResult,
  Who,
} from '../../../../packages/shared/mixer.ts'
import type { Db } from '../db/db.ts'
import type { Log } from '../log.ts'
import type { ChangeEngine } from '../engine/engine.ts'
import type { X32Client } from '../mixer/client.ts'
import { bandHz, type Frame } from '../mixer/meters.ts'
import { Analysis } from './analysis.ts'

/** 분석기 번호: 98–129 가 채널 1–32 의 EQ 뒤. 이미 깎아 둔 소리를 또 깎자고 하지 않으려고 EQ 뒤를 듣는다 */
const POST_EQ = 98
const isOurs = (source: number) => source >= POST_EQ && source < POST_EQ + 32
/** 되돌릴 번호를 적어 두는 설정. 점검하다 프로그램이 꺼져도 다음에 되돌린다 */
const BACK = 'rtaBack'
const PACE = {
  /** 분석기는 천천히 내려가므로, 앞 채널의 소리가 사라질 때까지 기다린다 */
  settleMs: 1000,
  /** 소리가 나는 동안 모을 장 수(약 0.05초에 한 장) */
  frames: 80,
  waitMs: 15_000,
  /** 되돌리지 못했을 때 다시 해 보는 간격 */
  retryMs: 5000,
}
const HEARD_DB = -45
/** 채널에는 소리가 있는데 분석기가 이보다 조용하면 다른 곳을 듣고 있는 것이다 */
const BLANK_DB = -100
const RECENT_MS = 10_000
/** 노래도 1초쯤은 음을 끈다 */
const HOWL_SECONDS = 2

// 아래 기준은 보통 말소리의 대역별 평균(LTASS)에서 멀리 벗어난 것만 잡도록 잡았다.
// 보통 말소리는 rumble 약 -23, mud 약 10, dull 약 -13 이다. 실물에서 헛알림이 잦으면 여기서 고친다
const RUMBLE_DB = -12
const MUD_DB = 18
const DULL_DB = -22
const HISS_DB = 0

const hz = Array.from({ length: 100 }, (_, i) => bandHz(i))
const inside = (lo: number, hi: number) => hz.flatMap((f, i) => (f >= lo && f < hi ? [i] : []))
const mean = (dbs: number[]) =>
  10 * Math.log10(dbs.reduce((sum, db) => sum + 10 ** (db / 10), 0) / dbs.length)
const level = (bands: number[], lo: number, hi: number) => mean(inside(lo, hi).map((i) => bands[i]))
const averaged = (frames: number[][]) => hz.map((_, i) => mean(frames.map((f) => f[i])))
const loudest = (bands: number[], lo: number, hi: number) =>
  Math.round(hz[inside(lo, hi).reduce((best, i) => (bands[i] > bands[best] ? i : best))])
/** 큰 쪽 10% 의 경계 */
const high = (list: number[]) =>
  list.toSorted((a, b) => a - b)[Math.min(list.length - 1, Math.floor(list.length * 0.9))]

/** 소리가 나는 동안의 분석기 값(100칸)들로 거슬리는 소리를 찾는다. marks 는 기준을 맞출 때 볼 숫자 */
export function judge(frames: number[][]): { issues: Issue[]; marks: Record<string, number> } {
  const all = averaged(frames)
  const speech = level(all, 1000, 4000)
  const sharp = frames.map((f) => level(f, 5000, 10_000))
  const marks = {
    rumble: level(all, 20, 60) - level(all, 200, 500),
    mud: level(all, 160, 500) - speech,
    dull: level(all, 2000, 5000) - level(all, 300, 1000),
    // ㅅ 소리는 짧아서 평균에 묻힌다. 가장 셀 때끼리 견준다
    hiss: high(sharp) - high(frames.map((f) => level(f, 300, 3000))),
  }
  const issues: Issue[] = []
  if (marks.rumble > RUMBLE_DB) issues.push({ what: 'rumble', hz: loudest(all, 20, 100) })
  if (marks.mud > MUD_DB) issues.push({ what: 'mud', hz: loudest(all, 160, 500) })
  // 먹먹한 소리는 대개 또렷하지도 않다. 깎는 것부터 하고 다시 듣는다
  else if (marks.dull < DULL_DB) issues.push({ what: 'dull', hz: 3000 })
  if (marks.hiss > HISS_DB) {
    const worst = averaged(frames.filter((_, i) => sharp[i] >= high(sharp)))
    issues.push({ what: 'hiss', hz: loudest(worst, 5000, 10_000) })
  }
  return { issues, marks }
}

type Deps = {
  db: Db
  engine: ChangeEngine
  client: () => X32Client | undefined
  analysis: () => Analysis
  /** 채널 맵에서 목소리로 정했거나 이름으로 짐작한 채널 */
  voices: () => number[]
  log: Log['add']
  onChange: () => void
  /** 시험에서만 줄인다 */
  pace?: Partial<typeof PACE>
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

export class Sweeper {
  state: Sweep = { on: false, by: '', chs: [], results: [], end: '' }
  #d: Deps
  #pace: typeof PACE
  /** 멈추라고 한 이유 */
  #why = ''
  #hear: ((bands: number[]) => void) | undefined
  #running: Promise<unknown> = Promise.resolve()
  #retry: NodeJS.Timeout | undefined
  #closed = false
  #backing: Promise<boolean> = Promise.resolve(true)

  constructor(deps: Deps) {
    this.#d = deps
    this.#pace = { ...PACE, ...deps.pace }
  }

  #set(patch: Partial<Sweep>) {
    this.state = { ...this.state, ...patch }
    this.#d.onChange()
  }

  start(who: Who, picked?: number[]) {
    const { engine, client, analysis, voices } = this.#d
    if (this.state.on) throw new Error('이미 채널을 점검하는 중입니다.')
    if (client()?.status.phase !== 'ready')
      throw new Error('믹서와 연결된 뒤에 점검할 수 있습니다.')
    if (engine.viewOnly)
      throw new Error(
        '지금은 보기만 하는 상태입니다. 채널 점검은 믹서의 분석기(RTA)가 듣는 곳을 바꾸므로 할 수 없습니다.',
      )
    if (engine.service)
      throw new Error(
        '예배 모드에서는 채널 점검을 하지 않습니다. 하는 동안 삐 소리(하울링) 경고가 쉬기 때문입니다.',
      )
    let chs = [...new Set(picked)].filter((c) => Number.isInteger(c) && c >= 1 && c <= 32)
    if (picked && !chs.length) throw new Error('들을 마이크를 골라 주세요.')
    if (!picked) {
      const mics = voices()
      if (!mics.length)
        throw new Error(
          '어느 채널이 목소리인지 알 수 없습니다. 관리자가 채널 맵에서 종류를 설교·사회·보컬·코러스로 골라 주세요.',
        )
      chs = mics.filter((c) => (analysis().summary(`ch/${c}`, RECENT_MS)?.peak ?? -90) > HEARD_DB)
      if (!chs.length)
        throw new Error(
          '지금 소리가 들어오는 목소리 마이크가 없습니다. 말하거나 노래하는 동안 눌러 주세요.',
        )
    }
    this.#why = ''
    this.#d.log('sweep', { who: who.name, chs })
    const results = this.state.results.filter((r) => !chs.includes(r.ch))
    this.#set({ on: true, by: who.name, ch: undefined, chs, results, end: '' })
    this.#running = this.#run(chs)
      .catch((e: Error) => e.message)
      .then(async (end) => {
        const returned = await this.back().catch(() => false)
        // 마지막 채널의 소리가 남은 값을 메인 소리로 잘못 보지 않게 한다
        await sleep(this.#pace.settleMs)
        const left = returned
          ? ''
          : '믹서의 분석기(RTA)가 듣는 곳을 되돌리지 못했습니다. 믹서가 답하면 저절로 되돌립니다. 급하면 믹서의 METERS → RTA 화면에서 직접 골라 주세요.'
        this.#d.log('sweep-end', { end, returned })
        this.#set({ on: false, ch: undefined, end: [end, left].filter(Boolean).join(' ') })
        if (!returned) this.#later()
      })
  }

  stop(why: string) {
    if (this.state.on) this.#why ||= why
  }

  close() {
    this.#closed = true
    clearTimeout(this.#retry)
    this.stop('프로그램을 끔')
  }

  /** 믹서가 잠깐 답하지 않았을 뿐이면 다시 연결됐다는 알림이 없다. 되돌릴 때까지 다시 해 본다 */
  #later() {
    if (this.#closed) return
    clearTimeout(this.#retry)
    this.#retry = setTimeout(async () => {
      if (this.state.on) return // 새 점검이 시작할 때 되돌린다
      if (!(await this.back().catch(() => false))) this.#later()
      else if (!this.state.on) this.#set({ end: '믹서의 분석기(RTA)를 되돌렸습니다.' })
    }, this.#pace.retryMs)
  }

  /** 점검하는 동안의 분석기 값은 여기서만 쓴다. true 면 메인 소리를 살피는 곳에 주지 않는다 */
  take(frame: Frame): boolean {
    if (!this.state.on || frame.kind !== 'rta') return false
    this.#hear?.(frame.bands)
    return true
  }

  /** 음색이나 저음 잘라내기가 바뀐 채널은 다시 듣기 전에는 옛 결과로 카드를 만들지 않는다 */
  changed(values: Record<string, unknown>) {
    const chs = new Set(
      Object.keys(values).map((a) => Number(/^\/ch\/(\d\d)\/(eq|preamp\/hp)/.exec(a)?.[1])),
    )
    const old = (r: SweepResult) => chs.has(r.ch) && r.issues.length > 0 && !r.stale
    if (!this.state.results.some(old)) return
    this.#set({ results: this.state.results.map((r) => (old(r) ? { ...r, stale: true } : r)) })
  }

  status({ phase }: MixerStatus) {
    if (phase === 'ready') void this.#running.then(() => this.back()).catch(() => {})
    else this.stop('믹서와 끊겼거나 씬이 바뀌어 멈췄습니다.')
  }

  /** 분석기를 처음 듣던 곳으로 돌린다. 되돌릴 것이 없거나 되돌렸으면 true */
  back(): Promise<boolean> {
    // 겹쳐 돌면 늦게 끝난 쪽이 새 점검이 적어 둔 번호를 지울 수 있어 하나씩 한다
    this.#backing = this.#backing.catch(() => false).then(() => this.#back())
    return this.#backing
  }

  async #back(): Promise<boolean> {
    const { db, engine, client } = this.#d
    const saved = db.getSetting(BACK)
    if (!saved) return true
    const now = await client()?.rtaSource()
    if (now === undefined) return false
    // 그사이 사람이 다른 곳을 골랐으면 그대로 둔다
    if (isOurs(now) && !(await engine.tap(Number(saved), true))) return false
    db.setSetting(BACK, '')
    return true
  }

  /** 다 들었으면 빈 글, 아니면 그 이유 */
  async #run(chs: number[]): Promise<string> {
    const { db, engine, client } = this.#d
    const from = (await this.back()) ? await client()?.rtaSource() : undefined
    if (from === undefined)
      return '믹서의 분석기(RTA)가 지금 무엇을 듣는지 읽지 못해 점검하지 않았습니다. 믹서는 바꾸지 않았습니다.'
    db.setSetting(BACK, String(from))
    for (const ch of chs) {
      if (this.#why) return this.#why
      this.#set({ ch })
      const source = POST_EQ + ch - 1
      if (!(await engine.tap(source)))
        return '믹서가 분석기(RTA)의 듣는 곳을 바꾸지 않아 점검하지 못했습니다. 믹서 펌웨어가 이 방법을 받지 않을 수 있습니다.'
      const result = await this.#listen(ch)
      if (this.#why) return this.#why
      const now = await client()?.rtaSource()
      if (now !== undefined && now !== source) {
        // 다른 채널을 골랐어도 사람이 고른 것이므로 되돌리지 않는다
        db.setSetting(BACK, '')
        return '믹서에서 누가 분석기(RTA)를 쓰고 있어 멈췄습니다.'
      }
      this.#set({ results: [...this.state.results, result].toSorted((a, b) => a.ch - b.ch) })
    }
    return ''
  }

  async #listen(ch: number): Promise<SweepResult> {
    const { analysis, log } = this.#d
    const { settleMs, frames: need, waitMs } = this.#pace
    const frames: number[][] = []
    let blank = 0
    let howl: number | undefined
    const ear = new Analysis()
    await sleep(settleMs)
    this.#hear = (bands) => {
      ear.add({ kind: 'rta', bands })
      // 끄는 노랫소리에는 배음이 있어 봉우리가 여럿이다
      const rings = ear.feedback()
      if (rings.length === 1 && rings[0].seconds >= HOWL_SECONDS) howl = rings[0].hz
      if ((analysis().latest().ch[ch - 1] ?? -90) < HEARD_DB) return
      if (Math.max(...bands) < BLANK_DB) blank++
      else frames.push(bands)
    }
    const until = performance.now() + waitMs
    while (!this.#why && frames.length < need && performance.now() < until) await sleep(50)
    this.#hear = undefined
    const at = Date.now()
    const { issues, marks } = frames.length ? judge(frames) : { issues: [], marks: {} }
    log('sweep-heard', {
      ch,
      frames: frames.length,
      blank,
      howl,
      ...Object.fromEntries(Object.entries(marks).map(([k, v]) => [k, +v.toFixed(1)])),
    })
    if (howl) issues.unshift({ what: 'howl', hz: howl })
    if (frames.length >= need / 4) return { ch, at, issues }
    return {
      ch,
      at,
      issues: [],
      problem:
        blank > frames.length
          ? '채널에는 소리가 있는데 믹서의 분석기(RTA)에는 들어오지 않습니다.'
          : '소리가 거의 없어 듣지 못했습니다. 그 마이크로 말하는 동안 다시 눌러 주세요.',
    }
  }
}
