// 변경 엔진: 믹서에 쓰는 유일한 곳. 검사 → 이전 값 저장 → 실행(램프) → 다시 읽어 확인 → 기록
import { label, some, stripName } from '../../../../packages/shared/labels.ts'
import {
  busPair,
  membersOf,
  SCENE_MAX,
  SCENE_NAME,
  sceneText,
  slotNext,
  two,
  UNDO,
  type ChangeItem,
  type ChangeResult,
  type DiffItem,
  type Limits,
  type LogEntry,
  type SceneAct,
  type SceneInfo,
  type Slot,
  type Snapshot,
  type Source,
  type Value,
  type Values,
  type Who,
} from '../../../../packages/shared/mixer.ts'
import type { Db } from '../db/db.ts'
import type { X32Client } from '../mixer/client.ts'
import { looksSame, normalize, ramp, same } from '../mixer/params.ts'
import { check, kindOf, opens, QUIET_DB, type Verdict } from './rules.ts'

const TOTAL_WINDOW_MS = 30_000
const MERGE_MS = 2000 // 페이더를 끄는 동안의 변경은 기록 한 줄로 모은다
const RAMP_DB = 3
const RAMP_STEPS = 20
const RAMP_STEP_MS = 25
const AUTO_SNAPSHOTS = 50
const PROPOSAL_ITEMS = 4

export type Request = {
  who: Who
  source: Source
  items: ChangeItem[]
  reason?: string
  confirmed?: boolean
  /** 이 값일 때만 바꾼다(그사이 다른 곳에서 바뀌었는지 확인) */
  expected?: Map<string, Value>
  /** 다른 채널의 설정을 그대로 베끼는 카드 */
  copy?: boolean
  /** 이 기록을 되돌리는 변경 */
  undoes?: number
}
type Deps = {
  db: Db
  client: () => X32Client | undefined
  limits: () => Limits
  /** 사람에게 보일 이름을 채널 맵대로 바꾼 값 */
  named: (values: Values) => Values
  /** group 이면 DCA·뮤트 그룹에 묶인 채널까지 본다 */
  isProtected: (address: string, group: boolean) => boolean
  /** 이 버스로 보내는 양을 바꿀 때 누구에게 들리는지 묻는 글 */
  sendsTo?: (bus: string) => string | undefined
  isClipping: (address: string) => boolean
  /** 메인 출력이 이미 큰지, 이 채널에 들어오는 소리가 없는지(AI 제안에만 쓴다) */
  isHot: () => boolean
  isSilent: (address: string) => boolean
  /** 예배 시간표. 예배마다 부를 씬이 적혀 있다 */
  slots: () => Slot[]
  onLog: (e: LogEntry) => void
}
type Item = LogEntry['items'][number]
/** 검사를 통과한 변경. question 이 있으면 사람에게 한 번 더 묻는다 */
type Checked = { ok: true; client: X32Client; items: Item[]; question: string }
/** rule 은 AI 에게 돌려줄 이유(이름 대신 주소로 적는다) */
type Refusal = ChangeResult & { ok: false; rule?: string }

export const canSave = (address: string) => ![undefined, 'phantom'].includes(kindOf(address))
const refuse = (text: string, need: 'no' | 'confirm' = 'no'): Refusal => ({
  ok: false,
  need,
  text,
})
/** 채널·버스·묶음을 끄거나 뮤트 그룹을 켜는 것 */
const isOff = ({ address, value }: ChangeItem) =>
  kindOf(address) === 'muteGroup' ? value === true : kindOf(address) === 'on' && value === false
/** 짝지은 버스는 한쪽을 바꾸면 다른 쪽도 따라가므로 같은 것으로 본다 */
const slot = (address: string) =>
  address.replace(/^\/bus\/(\d\d)/, (_, n) => `/bus/${Math.ceil(Number(n) / 2)}`)
const VIEW_ONLY = '지금은 보기만 하는 상태입니다. 관리자가 설정에서 풀어야 바꿀 수 있습니다.'
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

export class ChangeEngine {
  /** 예배 모드 */
  service = false
  /** 보기만: 믹서에 아무것도 쓰지 않는다. 제안 카드는 볼 수 있게 #check 가 아니라 #apply 에서 막는다 */
  viewOnly = false
  #deps: Deps
  #line: Promise<unknown> = Promise.resolve()
  /** 씬을 부르는 중. 이때 쓴 값은 씬이 덮을 수 있다 */
  #loading = false
  /** 처리 중이거나 줄에서 기다리는 작업이 만지는 것 */
  #pending = new Set<string[]>()
  /** 주소마다 최근 30초의 변경: 언제, 바뀌기 전 값 */
  #recent = new Map<string, { at: number; before: Value }[]>()

  constructor(deps: Deps) {
    this.#deps = deps
  }

  /** 모든 변경은 들어온 순서대로 하나씩 처리한다. 사람이 급히 끄는 것만 줄을 서지 않는다 */
  apply(req: Request): Promise<ChangeResult> {
    const mine = req.items.map((i) => slot(i.address))
    // 앞의 작업이 같은 것을 만지고 있으면 그 뒤에 해야 끈 것이 다시 켜지지 않는다
    const hurry =
      req.source === 'manual' &&
      !this.#loading &&
      req.items.every(isOff) &&
      !mine.some((s) => [...this.#pending].some((p) => p.includes(s)))
    this.#pending.add(mine)
    const run = (hurry ? Promise.resolve() : this.#line)
      .then(() => this.#apply(req))
      .catch((e: Error) => refuse(`바꾸지 못했습니다. ${e.message}`))
      .finally(() => this.#pending.delete(mine))
    this.#line = Promise.all([this.#line, run])
    return run
  }

  /** 바꾸지 않고 안전 규칙만 본다. AI 제안을 카드로 띄우기 전에 쓴다 */
  review(req: Request): Promise<Checked | Refusal> {
    return this.#check(req).catch((e: Error) => refuse(`확인하지 못했습니다. ${e.message}`))
  }

  async #check(req: Request): Promise<Checked | Refusal> {
    const client = this.#deps.client()
    if (client?.status.phase !== 'ready') return refuse('믹서와 연결된 뒤에 바꿀 수 있습니다.')
    const values = this.#deps.named(Object.fromEntries(client.values))

    const wanted: { address: string; to: Value }[] = []
    for (const { address, value } of req.items) {
      const to = normalize(address, value)
      if (to === undefined || !kindOf(address))
        return refuse('이 프로그램에서는 바꿀 수 없는 항목입니다.')
      wanted.push({ address, to })
    }
    if (new Set(wanted.map((w) => w.address)).size !== wanted.length)
      return refuse('같은 항목이 두 번 들어 있습니다.')
    if (req.source === 'proposal' && this.service && wanted.length > PROPOSAL_ITEMS)
      return refuse(`예배 모드에서는 한 제안에 ${PROPOSAL_ITEMS}개까지만 바꿀 수 있습니다.`)
    // 여러 채널을 한 번에 맞출 때도 사람이 카드를 읽고 알 수 있어야 한다
    const leaves = new Set(wanted.map((w) => w.address.replace(/^(\/[a-z]+\/)\d+/, '$1')))
    if (req.source === 'proposal' && !req.copy && leaves.size > PROPOSAL_ITEMS)
      return refuse(
        `한 제안에서는 서로 다른 항목을 ${PROPOSAL_ITEMS}가지까지만 바꿀 수 있습니다. 같은 항목은 여러 채널을 함께 바꿀 수 있습니다.`,
      )

    // 화면에 보이는 값이 아니라 믹서의 지금 값을 기준으로 한다
    const now = await readAll(
      client,
      wanted.map((w) => w.address),
    )
    let question = ''
    let asks = 0
    for (const { address, to } of wanted) {
      const current = now.get(address)!
      const expected = req.expected?.get(address)
      const moved = expected !== undefined && !same(address, expected, current)
      if (moved && req.source === 'proposal')
        return refuse(`${label(values, address)} 값이 그사이 바뀌었습니다. 다시 물어봐 주세요.`)
      if (moved)
        question ||= `${label(values, address)} 값이 그사이 다른 곳에서 바뀌었습니다. 덮어쓸까요?`
      // 되돌리기도 소리를 켤 때는 묻는다. 복원은 바뀔 목록을 보고 승인받으므로 묻지 않는다
      const v =
        this.verdict(req, address, to, current) ??
        (req.undoes && !same(address, to, current) ? opens(address, to) : undefined)
      if (v?.need === 'no')
        return {
          ...refuse(`${label(values, address)}: ${v.text}`),
          rule: `${address}: ${v.text}`,
        }
      const [, dca, mute] = address.match(/^\/dca\/(\d)\/on$|^\/config\/mute\/(\d)$/) ?? []
      const who = v
        ? membersOf(values, dca ? 'dca' : 'mute', Number(dca ?? mute)).map((id) =>
            stripName(values, id),
          )
        : []
      if (v) asks++
      if (v)
        question ||= `${label(values, address)}: ${v.text}${who.length ? ` 켜지는 것: ${some(who)}` : ''}`
    }
    const items = wanted
      .map(({ address, to }) => ({ address, before: now.get(address)!, after: to }))
      .filter((i) => !same(i.address, i.before, i.after))
    if (req.source === 'proposal') {
      // 채널 여럿을 함께 올리면 묶음 페이더를 올린 것과 같다
      const most = this.once('group')
      const floor = (v: Value) => Math.max(v as number, QUIET_DB)
      const rises = items
        .filter((i) => kindOf(i.address) === 'fader')
        .map((i) => floor(i.after) - floor(i.before))
        .filter((by) => by > 0)
      if (rises.length > PROPOSAL_ITEMS && Math.max(...rises) > most + 0.15)
        return refuse(`채널 여러 개를 함께 올릴 때는 ${most} dB까지만 됩니다.`)
    }
    if (asks > 1) question += `\n확인할 것이 ${asks - 1}개 더 있습니다. 카드의 목록을 봐 주세요.`
    return { ok: true, client, items, question }
  }

  async #apply(req: Request): Promise<ChangeResult> {
    if (this.viewOnly) return refuse(VIEW_ONLY)
    const checked = await this.#check(req)
    if (!checked.ok) return refuse(checked.text, checked.need)
    const { client, items, question } = checked
    if (question && !req.confirmed) return refuse(question, 'confirm')
    if (!items.length) {
      if (req.undoes) this.#markUndone(req.undoes)
      return { ok: true, entry: null }
    }

    // 디스크가 가득 차 기록하지 못해도 급한 뮤트는 되어야 한다
    let lost = false as boolean
    const keep = <T>(save: () => T): T | undefined => {
      try {
        return save()
      } catch {
        lost = true
      }
    }
    // 쓰기 전에 남겨야 중간에 꺼져도 이전 값을 알 수 있다
    const id = keep(() => this.#record(req, items))
    for (const i of items) this.#remember(i.address, i.before)
    const good = await write(client, items).catch(() => false)
    const entry = keep(() => {
      if (!good && id)
        this.#deps.db.sql.prepare("UPDATE change_log SET result = 'failed' WHERE id = ?").run(id)
      if (good && req.undoes) this.#markUndone(req.undoes)
      return id && this.entry(id)
    })
    if (entry) this.#deps.onLog(entry)
    const note =
      '바뀌었지만 기록은 남기지 못해 되돌리기로는 돌아올 수 없습니다. 방송실 PC의 디스크에 빈 자리가 있는지 확인해 주세요.'
    return good
      ? { ok: true, entry: entry || null, ...(lost && { note }) }
      : refuse('믹서에 값이 제대로 들어갔는지 확인하지 못했습니다. 믹서 화면을 확인해 주세요.')
  }

  /** 분석기(RTA)가 들을 곳을 바꾼다. 소리는 그대로다. back 은 원래대로 돌리는 것이라 보기만일 때도 한다 */
  tap(n: number, back = false): Promise<boolean> {
    const run = this.#line
      .then(() => (this.viewOnly && !back ? false : (this.#deps.client()?.aim(n) ?? false)))
      .catch(() => false)
    this.#line = run
    return run
  }

  // ── 씬 ──

  scenes(): Promise<SceneInfo[]> {
    const client = this.#deps.client()
    if (client?.status.phase !== 'ready') throw new Error('믹서와 연결된 뒤에 씬을 볼 수 있습니다.')
    return client.scenes()
  }
  slots = () => this.#deps.slots()

  /** 바꾸지 않고 안전 규칙만 본다. 되면 사람에게 물을 글을 돌려준다 */
  async reviewScene(
    who: Who,
    act: SceneAct,
  ): Promise<{ ok: true; client: X32Client; question: string } | Refusal> {
    const client = this.#deps.client()
    const { n, name } = act
    const load = act.do === 'load'
    if (client?.status.phase !== 'ready') return refuse('믹서와 연결된 뒤에 할 수 있습니다.')
    if (who.role === 'reporter') return refuse('보기만 할 수 있는 역할입니다.')
    if (!Number.isInteger(n) || n < 0 || n > SCENE_MAX) return refuse('씬 번호는 0–99입니다.')
    if (load && this.service)
      return refuse(
        '예배 모드에서는 씬을 부를 수 없습니다. 소리가 한꺼번에 바뀌므로 예배 전에만 부릅니다.',
      )
    const planned = this.slots().some((s) => s.scene === n)
    if (load && who.role !== 'admin' && !planned)
      return refuse(
        '봉사자는 관리자가 예배에 정해 둔 씬만 부를 수 있습니다. 관리자가 점검 탭에서 정해 줍니다.',
      )
    if (!load && n === 0) return refuse('0번은 믹서의 처음 상태가 들어 있는 칸이라 쓰지 않습니다.')
    if (!load && !SCENE_NAME.test(name))
      return refuse('씬 이름은 영문과 숫자로 16자까지 적어 주세요.')

    const now = await client.sceneName(n)
    if (load && now === undefined) return refuse(`씬 ${two(n)}번은 비어 있습니다.`)
    if (now !== (load ? name : act.old))
      return refuse('씬 목록이 그사이 바뀌었습니다. 목록을 다시 보고 골라 주세요.')
    if (!load && now !== undefined && who.role !== 'admin')
      return refuse('이미 있는 씬을 덮어쓰는 것은 관리자만 할 수 있습니다.')
    const title = `씬 ${two(n)}번(${now ?? name})`
    const next = slotNext(this.slots())
    const other = next?.scene !== undefined && next.scene !== n
    if (load)
      return {
        ok: true,
        client,
        question: [
          `${title}을 부릅니다. 페이더·뮤트·음색은 물론 메인 크기, 마이크 전원(팬텀), 라우팅까지 저장된 대로 한꺼번에 바뀝니다. 갑자기 큰 소리가 날 수 있으니 예배당에 알리고 누르세요.`,
          other && `지금 예배에 정해 둔 씬은 ${two(next.scene!)}번입니다. 번호를 다시 봐 주세요.`,
          '지금 상태는 기록 탭의 「저장한 상태」에 남겨 둡니다. 마이크 전원과 라우팅은 거기서 되돌릴 수 없습니다.',
        ]
          .filter(Boolean)
          .join('\n'),
      }
    return {
      ok: true,
      client,
      question:
        now === undefined
          ? ''
          : `${title}에 지금 믹서 상태를 덮어씁니다. 전에 저장한 내용은 사라지고 되돌릴 수 없습니다.`,
    }
  }

  /** 씬을 부르거나 저장한다. 다른 변경과 같은 줄에서 차례로 한다 */
  scene(who: Who, act: SceneAct, source: Source, confirmed = false): Promise<ChangeResult> {
    const run = this.#line
      .then(() => this.#scene(who, act, source, confirmed))
      .catch((e: Error) => refuse(`하지 못했습니다. ${e.message}`))
      .finally(() => (this.#loading = false))
    this.#line = run
    return run
  }

  async #scene(who: Who, act: SceneAct, source: Source, confirmed: boolean): Promise<ChangeResult> {
    if (this.viewOnly) return refuse(VIEW_ONLY)
    const load = act.do === 'load'
    this.#loading = load
    const checked = await this.reviewScene(who, act)
    if (!checked.ok) return refuse(checked.text)
    const { client, question } = checked
    if (question && !confirmed) return refuse(question, 'confirm')
    const title = `씬 ${two(act.n)}`
    // 지금 상태를 남기지 못하면(디스크 가득 참) 부르지 않는다. 돌아올 길이 없어진다
    if (load) this.takeSnapshot(`${title} 부르기 전`, true)
    const id = this.#record({ who, source, reason: sceneText(act), items: [] }, [])
    const good = await (load ? client.recall(act.n) : client.store(act.n, act.name)).catch(
      () => false,
    )
    if (load) this.#recent.clear() // 씬이 바꾼 값은 사람이 조금씩 올린 것으로 세지 않는다
    if (!good)
      this.#deps.db.sql.prepare("UPDATE change_log SET result = 'failed' WHERE id = ?").run(id)
    const entry = this.entry(id)!
    this.#deps.onLog(entry)
    return good
      ? { ok: true, entry }
      : refuse(
          `${title}번을 ${load ? '불렀는지' : '저장했는지'} 확인하지 못했습니다. 믹서 화면을 확인해 주세요.`,
        )
  }

  /** 지금 한 번에 바꿀 수 있는 dB */
  once(kind: keyof Limits) {
    return this.#deps.limits()[kind][this.service ? 1 : 0]
  }

  verdict(
    req: Pick<Request, 'who' | 'source' | 'copy'>,
    address: string,
    to: Value,
    now: Value,
  ): Verdict {
    const unit = address.match(/^\/ch\/\d\d\/(?:gate|dyn)\//)?.[0]
    const values = this.#deps.client()?.values
    return check({
      address,
      to,
      now,
      before: this.#lately(address)[0]?.before ?? now,
      role: req.who.role,
      source: req.source,
      service: this.service,
      limits: this.#deps.limits(),
      isProtected: this.#deps.isProtected(address, req.source === 'proposal'),
      sendsTo: this.#deps.sendsTo?.(address.match(/^\/ch\/\d\d\/mix\/(\d\d)\//)?.[1] ?? ''),
      clipping: this.#deps.isClipping(address),
      hot: req.source === 'proposal' && this.#deps.isHot(),
      silent: req.source === 'proposal' && this.#deps.isSilent(address),
      idle: !!unit && values?.get(`${unit}on`) === false,
      odd: !!unit && ['DUCK', 'EXP'].includes(String(values?.get(`${unit}mode`))),
      copy: req.copy,
    })
  }

  /** 짝지은 버스는 한쪽을 바꾸면 다른 쪽도 따라가므로 30초 동안 바뀐 양을 함께 센다 */
  #together(address: string) {
    const id = address.match(/^\/(bus\/\d\d)\/mix\/fader$/)?.[1]
    const pair = id && busPair(Object.fromEntries(this.#deps.client()?.values ?? []), id)
    return pair && pair < id ? address.replace(id, pair) : address
  }
  #lately(address: string) {
    return (this.#recent.get(this.#together(address)) ?? []).filter(
      (r) => Date.now() - r.at < TOTAL_WINDOW_MS,
    )
  }
  #remember(address: string, before: Value) {
    this.#recent.set(this.#together(address), [
      ...this.#lately(address),
      { at: Date.now(), before },
    ])
  }

  #record(req: Request, items: Item[]): number {
    const { sql } = this.#deps.db
    const last = this.history(1)[0]
    const merge =
      req.source === 'manual' &&
      last?.source === 'manual' &&
      last.result === 'ok' &&
      !last.undone &&
      last.who === req.who.name &&
      Date.now() - last.at < MERGE_MS &&
      items.length === 1 &&
      last.items.length === 1 &&
      last.items[0].address === items[0].address &&
      typeof items[0].after === 'number'
    if (merge) {
      const joined = [{ ...items[0], before: last.items[0].before }]
      sql
        .prepare('UPDATE change_log SET at = ?, items = ? WHERE id = ?')
        .run(Date.now(), JSON.stringify(joined), last.id)
      return last.id
    }
    const r = sql
      .prepare('INSERT INTO change_log (at, who, source, reason, items) VALUES (?, ?, ?, ?, ?)')
      .run(Date.now(), req.who.name, req.source, req.reason ?? '', JSON.stringify(items))
    return Number(r.lastInsertRowid)
  }

  #markUndone(id: number) {
    this.#deps.db.sql.prepare('UPDATE change_log SET undone = 1 WHERE id = ?').run(id)
    this.#deps.onLog(this.entry(id)!)
  }

  entry(id: number): LogEntry | undefined {
    const row = this.#deps.db.sql.prepare('SELECT * FROM change_log WHERE id = ?').get(id)
    return row && toEntry(row)
  }
  history(count = 200): LogEntry[] {
    return this.#deps.db.sql
      .prepare('SELECT * FROM change_log ORDER BY id DESC LIMIT ?')
      .all(count)
      .map(toEntry)
  }

  /** 기록 하나를 되돌린다 */
  async undo(who: Who, id: number, confirmed = false): Promise<ChangeResult> {
    const e = this.entry(id)
    if (!e || e.undone) return refuse('이미 되돌린 변경입니다.')
    if (!e.items.length)
      return refuse(
        '씬은 되돌리기로 돌아오지 않습니다. 기록 탭의 「저장한 상태」에서 「부르기 전」을 골라 복원해 주세요.',
      )
    // 프리셋처럼 여럿일 때 하나가 막혔다고 나머지까지 못 되돌리면 안 된다
    const free = e.items.filter(
      (i) => !this.verdict({ who, source: 'restore' }, i.address, i.before, i.after),
    )
    const items = free.length ? free : e.items
    return this.apply({
      who,
      source: 'restore',
      reason: UNDO,
      items: items.map((i) => ({ address: i.address, value: i.before })),
      expected: new Map(items.map((i) => [i.address, i.after])),
      confirmed,
      undoes: id,
    })
  }

  /** 기록 하나를 되돌리면 무엇이 바뀌는지 */
  undoDiff(who: Who, id: number): DiffItem[] {
    const items = this.entry(id)?.items ?? []
    return this.compare(who, Object.fromEntries(items.map((i) => [i.address, i.before])))
  }

  /** 두 시각 사이의 기록. 오래된 것부터 */
  between(from: number, to: number): LogEntry[] {
    return this.#deps.db.sql
      .prepare('SELECT * FROM change_log WHERE at BETWEEN ? AND ? ORDER BY id')
      .all(from, to)
      .map(toEntry)
  }

  /** 저장할 지금 상태. 팬텀은 한꺼번에 바꾸면 큰 잡음이 나므로 넣지 않는다 */
  current(): Values {
    const client = this.#deps.client()
    if (client?.status.phase !== 'ready') throw new Error('믹서와 연결된 뒤에 저장할 수 있습니다.')
    return Object.fromEntries([...client.values].filter(([a]) => canSave(a)))
  }

  takeSnapshot(reason: string, auto = false) {
    const data = this.current()
    const { sql } = this.#deps.db
    sql
      .prepare('INSERT INTO snapshots (at, reason, auto, data) VALUES (?, ?, ?, ?)')
      .run(Date.now(), reason, auto ? 1 : 0, JSON.stringify(data))
    sql
      .prepare(
        `DELETE FROM snapshots WHERE auto = 1 AND id NOT IN
         (SELECT id FROM snapshots WHERE auto = 1 ORDER BY id DESC LIMIT ?)`,
      )
      .run(AUTO_SNAPSHOTS)
  }
  snapshots(): Snapshot[] {
    return this.#deps.db.sql
      .prepare('SELECT id, at, reason FROM snapshots ORDER BY id DESC')
      .all() as Snapshot[]
  }

  /** 저장한 상태로 돌리면 무엇이 바뀌는지 */
  diff(who: Who, snapshotId: number): DiffItem[] {
    const row = this.#deps.db.sql.prepare('SELECT data FROM snapshots WHERE id = ?').get(snapshotId)
    if (!row) throw new Error('저장한 상태를 찾을 수 없습니다.')
    return this.compare(who, JSON.parse(String(row.data)))
  }

  compare(who: Who, saved: Values): DiffItem[] {
    const values = this.#deps.client()?.values
    return Object.entries(saved).flatMap(([address, to]) => {
      const from = values?.get(address)
      if (from === undefined || looksSame(address, from, to)) return []
      const v = this.verdict({ who, source: 'restore' }, address, to, from)
      return [{ address, from, to, ...(v && { blocked: v.text }) }]
    })
  }

  /** 미리 보여 준 차이 가운데 막히지 않은 것을 되돌린다. seen 은 사람이 본 목록 */
  async restore(
    who: Who,
    reason: string,
    items: DiffItem[],
    seen?: DiffItem[],
  ): Promise<ChangeResult> {
    const old = new Map(seen?.map((i) => [i.address, i]))
    const alike = items.every((i) => {
      const o = old.get(i.address)
      return (
        o &&
        !o.blocked === !i.blocked &&
        looksSame(i.address, i.from, o.from) &&
        looksSame(i.address, i.to, o.to)
      )
    })
    if (seen && (old.size !== items.length || !alike))
      return refuse('목록을 본 뒤에 바뀐 것이 있습니다. 새 목록을 보고 다시 눌러 주세요.')
    return this.apply({
      who,
      source: 'restore',
      reason,
      items: items.filter((i) => !i.blocked).map((i) => ({ address: i.address, value: i.to })),
    })
  }
}

async function readAll(client: X32Client, addresses: string[]) {
  const out = new Map<string, Value>()
  for (let i = 0; i < addresses.length; i += 8)
    await Promise.all(addresses.slice(i, i + 8).map(async (a) => out.set(a, await client.read(a))))
  return out
}

/** 끄는 것을 먼저, 켜는 것을 마지막에 해서 바뀌는 동안 큰 소리가 나지 않게 한다 */
const turn = (i: Item) =>
  typeof i.after !== 'boolean' ? 1 : i.after === i.address.startsWith('/config/mute') ? 0 : 2
const isSlow = (i: Item) =>
  typeof i.after === 'number' &&
  ['fader', 'group', 'send', 'main', 'gain'].includes(kindOf(i.address)!) &&
  Math.abs(i.after - (i.before as number)) >= RAMP_DB

/** 다 맞게 들어갔으면 true */
async function write(client: X32Client, items: Item[]): Promise<boolean> {
  for (const step of [0, 1, 2]) {
    const now = items.filter((i) => turn(i) === step)
    for (const i of now) if (!isSlow(i)) client.write(i.address, i.after)
    const slow = now.filter(isSlow)
    const paths = slow.map((i) => ramp(i.address, i.before, i.after, RAMP_STEPS))
    for (let s = 0; slow.length && s < RAMP_STEPS; s++) {
      slow.forEach((i, n) => client.write(i.address, paths[n][s]))
      await sleep(RAMP_STEP_MS)
    }
  }
  // UDP 는 빠질 수 있으므로 다시 읽어 보고, 다르면 한 번만 다시 보낸다
  let wrong = items
  for (const retry of [true, false]) {
    const read = await readAll(
      client,
      wrong.map((i) => i.address),
    )
    wrong = wrong.filter((i) => !same(i.address, read.get(i.address)!, i.after))
    if (!wrong.length) return true
    if (retry) for (const i of wrong) client.write(i.address, i.after)
  }
  return false
}

const toEntry = (r: Record<string, unknown>): LogEntry => ({
  id: r.id as number,
  at: r.at as number,
  who: r.who as string,
  source: r.source as Source,
  reason: r.reason as string,
  items: JSON.parse(r.items as string),
  result: r.result as 'ok' | 'failed',
  undone: r.undone === 1,
})
