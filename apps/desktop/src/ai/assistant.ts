// AI 대화: 질문을 받아 도구를 오가며 답이나 제안 카드를 만든다. 적용은 사람이 누를 때 변경 엔진이 한다.
import {
  BACKUPS_MAX,
  ISSUES,
  PROVIDERS,
  type AiSettings,
  type AiSlot,
  type Alert,
  type ChangeResult,
  type Chat,
  type ChatItem,
  type Church,
  type Issue,
  type Limits,
  type Outcome as Felt,
  type Proposal,
  type ProposalOption,
  PLACES,
  quickText,
  SUPPORT_NAME,
  SYMPTOMS,
  type Provider,
  type QuickPick,
  type StripInfo,
  type Values,
  type Who,
} from '../../../../packages/shared/mixer.ts'
import { stripName } from '../../../../packages/shared/labels.ts'
import type { Db } from '../db/db.ts'
import { scrub, type Log } from '../log.ts'
import type { Recorder } from '../record.ts'
import type { ChangeEngine } from '../engine/engine.ts'
import { looksSame } from '../mixer/params.ts'
import { halfway } from '../engine/rules.ts'
import type { X32Client } from '../mixer/client.ts'
import type { Analysis } from '../state/analysis.ts'
import { diagnose, remedy } from './diagnose.ts'
import { systemPrompt } from './prompt.ts'
import { compare, listen, metersOf, RECHECK_MS, type Heard } from './recheck.ts'
import {
  ADAPTERS,
  AiError,
  explain,
  NET,
  SkipError,
  type Call,
  type Net,
  type Reply,
  type Result,
} from './providers.ts'
import {
  FELT,
  movesText,
  naming,
  numbering,
  overview,
  proposalText,
  runTool,
  TOOLS,
  usedStrips,
  type Context,
} from './tools.ts'

const ROUNDS = 8
const HISTORY_TURNS = 20
const CHAT_KEEP = 200
const QUESTION_MAX = 500
const SAY_MAX = 1000
const NO_AI: AiSettings = {
  fast: null,
  precise: null,
  backups: [],
  monthlyLimit: 10,
  hideNames: false,
  note: '',
}
const NOTE_MAX = 1000
const HISTORY_MS = 6 * 3600_000
/** AI 에게 알려 줄 지난 결과. 마이크나 사람이 바뀌면 옛 결과는 맞지 않는다 */
const PAST = 20
const PAST_MS = 180 * 24 * 3600_000
const LOOKING = '질문과 지금 믹서 상태를 살펴보는 중'
const READ: Record<string, string> = {
  get_overview: '믹서 상태',
  get_channels: '채널 설정',
  get_meter_summary: '소리 크기',
  get_spectrum_summary: '주파수 분석',
  get_recent_changes: '최근에 바꾼 것',
  get_feedback_alerts: '하울링 의심 주파수',
  get_scenes: '씬 목록',
}
// 답하지 못한 모델은 1분 쉬고, 이어서 실패하면 2, 4, 8… 분으로 늘린다(하루 한도에 걸린 경우)
const REST_MS = 60_000
const REST_MAX_MS = 3600_000
/** 예배 중이거나 빠른 모델이면 오래 기다리느니 다음 모델에 묻는 편이 낫다 */
const HURRY_MS = 30_000
const EMPTY = 'AI가 빈 답을 보냈습니다. 다시 물어봐 주세요.'
const slotKey = (s: AiSlot) => `${s.provider}/${s.model}`

/** 키를 저장할 때 잠그고 쓸 때 푼다(Electron safeStorage) */
export type Secret = { seal: (text: string) => string; open: (sealed: string) => string }
/** 사람이 알려 준 결과 하나. say 는 그때의 질문 */
type Past = { say: string; title: string; items: ProposalOption['items']; outcome: Felt }
type Deps = {
  /** 대화 */
  db: Db
  /** 키·모델·쓴 요금. 데모 모드에서도 실제 것을 쓴다 */
  appDb: Db
  log: Log['add']
  /** 상세 기록: AI 에 보낸 글과 받은 답 */
  record: Recorder['add']
  engine: ChangeEngine
  client: () => X32Client | undefined
  analysis: () => Analysis
  alerts: () => Alert[]
  strips: () => StripInfo[]
  limits: () => Limits
  church: () => Church
  secret: Secret
  /** 시험용 가짜 서버 주소 */
  baseURL?: string
  /** 적용한 뒤 다시 재기까지. 시험에서만 줄인다 */
  recheckMs?: number
  onChat: () => void
}

const isProvider = (p: unknown): p is Provider => Object.hasOwn(PROVIDERS, String(p))

function checkSlot(s: AiSlot): AiSlot {
  const model = String(s?.model ?? '').trim()
  if (!isProvider(s?.provider)) throw new Error('모르는 AI 회사입니다.')
  if (!model || model.length > 100) throw new Error('모델 이름을 골라 주세요.')
  const price = [0, 1].map((i) => s.price?.[i])
  if (!price.every((v) => typeof v === 'number' && v >= 0 && v <= 10_000))
    throw new Error('요금은 0 이상의 숫자로 적어 주세요.')
  return { provider: s.provider, model, price: price as [number, number] }
}

const needRole = (who: Who) => {
  if (who.role === 'reporter') throw new Error('보기만 할 수 있는 역할입니다.')
}

export class Assistant {
  #d: Deps
  #items: ChatItem[]
  #settings: AiSettings
  /** 대화를 지워도 번호를 다시 쓰지 않는다. 열려 있던 확인창이 다른 카드를 적용하면 안 된다 */
  #lastId: number
  #closed = false
  #running: AbortController | undefined
  #step: string | undefined
  /** 잠시 쉬는 모델 */
  #resting = new Map<string, { fails: number; until: number; why: unknown }>()
  /** 지금 적용하고 있는 카드. 두 번 누르거나, 우리가 쓴 값 때문에 만료되지 않게 한다 */
  #applying = new Set<number>()

  constructor(deps: Deps) {
    this.#d = deps
    this.#settings = { ...NO_AI, ...JSON.parse(deps.appDb.getSetting('ai') ?? 'null') }
    this.#items = deps.db.sql
      .prepare('SELECT data FROM chat ORDER BY id')
      .all()
      .map((r): ChatItem => {
        const item = JSON.parse(String(r.data))
        // 꺼져 있는 동안 무엇이 바뀌었는지 모른다
        if (item.proposal?.status === 'open') item.proposal.status = 'expired'
        return item
      })
    this.#lastId = this.#items.at(-1)?.id ?? 0
  }

  settings = () => this.#settings
  keys = () =>
    (Object.keys(PROVIDERS) as Provider[]).filter((p) => this.#d.appDb.getSetting(`aiKey.${p}`))
  chat = (): Chat => ({
    items: this.#items,
    busy: !!this.#running,
    step: this.#step,
    spent: this.#spent(),
  })

  save(s: AiSettings) {
    if (typeof s?.monthlyLimit !== 'number' || !(s.monthlyLimit >= 0 && s.monthlyLimit <= 10_000))
      throw new Error('월 한도는 0–10,000달러 사이로 적어 주세요.')
    const backups = s.backups ?? []
    if (!Array.isArray(backups) || backups.length > BACKUPS_MAX)
      throw new Error(`예비 모델은 ${BACKUPS_MAX}개까지 정할 수 있습니다.`)
    this.#settings = {
      fast: s.fast && checkSlot(s.fast),
      precise: s.precise && checkSlot(s.precise),
      backups: backups.map(checkSlot),
      monthlyLimit: s.monthlyLimit,
      hideNames: s.hideNames === true,
      note: String(s.note ?? '')
        .trim()
        .slice(0, NOTE_MAX),
    }
    this.#d.appDb.setSetting('ai', JSON.stringify(this.#settings))
    this.#resting.clear()
  }

  saveKey(provider: Provider, key: string) {
    if (!isProvider(provider)) throw new Error('모르는 AI 회사입니다.')
    const clean = String(key ?? '').trim()
    // HTTP 머리글에 들어가므로 한글이나 줄바꿈이 섞이면 안 된다
    if (!/^[\x21-\x7e]{0,500}$/.test(clean)) throw new Error('API 키를 다시 복사해 주세요.')
    this.#d.appDb.setSetting(`aiKey.${provider}`, clean && this.#d.secret.seal(clean))
    this.#resting.clear()
  }

  #key(provider: Provider): string {
    const sealed = this.#d.appDb.getSetting(`aiKey.${provider}`)
    if (!sealed) throw new SkipError(`설정에서 ${PROVIDERS[provider]}의 API 키를 넣어 주세요.`)
    try {
      return this.#d.secret.open(sealed)
    } catch {
      throw new SkipError('저장한 API 키를 읽지 못했습니다. 설정에서 키를 다시 넣어 주세요.')
    }
  }

  async models(provider: Provider): Promise<string[]> {
    if (!isProvider(provider)) throw new Error('모르는 AI 회사입니다.')
    try {
      return await ADAPTERS[provider].models(this.#key(provider), this.#d.baseURL)
    } catch (e) {
      throw new Error(explain(e))
    }
  }

  /** 연결 시험: 걸린 시간(초) */
  async test(raw: AiSlot): Promise<number> {
    const slot = checkSlot(raw)
    const start = performance.now()
    try {
      const next = this.#start(slot, {
        system: '연결 시험이다.',
        history: [{ role: 'user', text: '"됩니다"라고만 답해 줘.' }],
        tools: [],
        signal: AbortSignal.timeout(60_000),
      })
      await next()
      return +((performance.now() - start) / 1000).toFixed(1)
    } catch (e) {
      throw new Error(explain(e))
    }
  }

  /** 부를 때마다 한도를 보고, 쓴 만큼 적는다 */
  #start(
    { provider, model, price }: AiSlot,
    ask: Omit<Parameters<(typeof ADAPTERS)[Provider]['start']>[0], 'key' | 'model' | 'baseURL'>,
  ) {
    const { baseURL, appDb, log, record } = this.#d
    const next = ADAPTERS[provider].start({ ...ask, key: this.#key(provider), model, baseURL })
    return async (results?: Result[]): Promise<Reply> => {
      const free = price[0] === 0 && price[1] === 0
      if (!free && this.#spent() >= this.#settings.monthlyLimit)
        throw new SkipError(
          '이번 달 AI 요금 한도를 다 썼습니다. 설정에서 한도를 올리거나 직접 조작해 주세요.',
        )
      const sent = results ? { results } : { system: ask.system, history: ask.history }
      record('ai-ask', { provider, model, ...sent })
      const start = performance.now()
      const seconds = () => +((performance.now() - start) / 1000).toFixed(1)
      const r = await next(results).catch((e) => {
        const { status, message } = e as { status?: number; message?: string }
        log('ai-fail', { provider, model, seconds: seconds(), status, error: scrub(message) })
        throw e
      })
      log('ai', { provider, model, seconds: seconds(), ...r.usage, stop: r.stop })
      record('ai-answer', { provider, model, seconds: seconds(), ...r })
      const cost = (r.usage.input * price[0] + r.usage.output * price[1]) / 1e6
      appDb.sql
        .prepare(
          'INSERT INTO ai_usage (at, provider, model, input, output, cost) VALUES (?, ?, ?, ?, ?, ?)',
        )
        .run(Date.now(), provider, model, r.usage.input, r.usage.output, cost)
      if (r.stop === 'refused')
        throw new AiError('AI가 이 질문에는 답하지 않았습니다. 다르게 물어봐 주세요.')
      if (r.stop === 'cut') throw new AiError('답이 너무 길어 끊겼습니다. 나눠서 물어봐 주세요.')
      return r
    }
  }

  /** 첫 모델부터 차례로 시도한다. 한도·장애면 다음 모델에 처음부터 다시 묻는다 */
  async #chain<T>(
    first: AiSlot,
    run: (slot: AiSlot) => Promise<T>,
    signal?: AbortSignal,
  ): Promise<T> {
    const all = new Map([first, ...this.#backups()].map((s) => [slotKey(s), s]))
    const awake = [...all].filter(([k]) => (this.#resting.get(k)?.until ?? 0) <= Date.now())
    // 사람이 볼 이유: 실제로 실패한 것이 먼저이고, 한도처럼 건너뛴 것은 그것뿐일 때만
    let failed: unknown
    let skipped: unknown
    // 모두 쉬는 중이면 그래도 한 번씩 물어본다
    for (const [key, slot] of awake.length ? awake : all)
      try {
        const answer = await run(slot)
        this.#resting.delete(key)
        return answer
      } catch (e) {
        if (signal?.aborted || (e instanceof AiError && !(e instanceof SkipError))) throw e
        if (e instanceof SkipError) {
          skipped ??= e
          continue
        }
        failed ??= e
        const fails = (this.#resting.get(key)?.fails ?? 0) + 1
        const rest = Math.min(REST_MS * 2 ** (fails - 1), REST_MAX_MS)
        this.#resting.set(key, { fails, until: Date.now() + rest, why: e })
      }
    const asleep = [...all.keys()].map((k) => this.#resting.get(k)?.why).find(Boolean)
    throw failed ?? asleep ?? skipped
  }
  /** 키를 넣어 둔 예비 모델 */
  #backups = () =>
    this.#settings.backups.filter((s) => this.#d.appDb.getSetting(`aiKey.${s.provider}`))

  /** 이번 달에 쓴 요금 USD */
  #spent(): number {
    const now = new Date()
    const r = this.#d.appDb.sql
      .prepare('SELECT total(cost) AS cost FROM ai_usage WHERE at >= ?')
      .get(new Date(now.getFullYear(), now.getMonth()).getTime())
    return r!.cost as number
  }

  // ── 대화 ──

  #add(item: Omit<ChatItem, 'id' | 'at'>) {
    if (this.#closed) return
    const full = { ...item, id: ++this.#lastId, at: Date.now() }
    this.#items = [...this.#items, full].slice(-CHAT_KEEP)
    this.#store(full)
    // 새 대화를 시작하면 DB 에서는 지워지므로 기록에 남긴다
    this.#d.log('chat', full)
    this.#d.onChat()
  }
  /** 저장하지 못해도(디스크 가득 참) 대화와 적용은 이어져야 한다 */
  #store(item: ChatItem) {
    const { sql } = this.#d.db
    try {
      sql
        .prepare('INSERT OR REPLACE INTO chat (id, data) VALUES (?, ?)')
        .run(item.id, JSON.stringify(item))
      sql.prepare('DELETE FROM chat WHERE id < ?').run(this.#items[0].id)
    } catch (e) {
      this.#d.log('save-fail', { error: String(e) })
    }
  }
  #update(id: number, patch: Partial<Proposal>) {
    this.#items = this.#items.map((i) =>
      i.id === id ? { ...i, proposal: { ...i.proposal!, ...patch } } : i,
    )
    const item = this.#items.find((i) => i.id === id)
    this.#d.log('card', { id, ...patch })
    if (item) this.#store(item)
    this.#d.onChat()
  }

  clear(who: Who) {
    needRole(who)
    if (this.#running) throw new Error('AI가 답하는 중입니다. 먼저 멈춰 주세요.')
    if (this.#applying.size) throw new Error('제안을 적용하는 중입니다.')
    this.#items = []
    this.#d.db.sql.exec('DELETE FROM chat')
    this.#d.onChat()
  }

  stop(who: Who) {
    needRole(who)
    this.#running?.abort()
  }

  /** 질문을 받아들이면 바로 돌아오고, 답은 대화에 추가된다 */
  ask(who: Who, question: string, precise: boolean) {
    needRole(who)
    const text = String(question ?? '').trim()
    if (!text || text.length > QUESTION_MAX)
      throw new Error(`질문은 ${QUESTION_MAX}자 안으로 적어 주세요.`)
    if (this.#running) throw new Error('AI가 답하는 중입니다. 끝난 뒤에 물어봐 주세요.')
    const { fast, precise: careful } = this.#settings
    // 화면이 옛 설정을 보고 빈 칸을 골랐으면 다른 칸으로 묻는다
    const slot = (precise ? careful : fast) ?? careful ?? fast
    if (!slot) throw new Error('설정에서 AI 모델을 먼저 골라 주세요.')
    const net = {
      timeout: slot === fast || this.#d.engine.service ? HURRY_MS : NET.timeout,
      maxRetries: this.#backups().length ? 0 : NET.maxRetries,
    }

    const running = (this.#running = new AbortController())
    this.#add({ role: 'user', who: who.name, text })
    // 다음 모델에 물을 때 그사이 누른 빠른 버튼의 글이 질문 뒤에 끼지 않게 지금 것을 쓴다
    const talk = this.#items
    let tries = 0
    const answer = (s: AiSlot) => {
      this.#tell(tries++ ? `다른 AI 모델(${s.model})에 다시 묻는 중` : LOOKING)
      return this.#answer(who, s, talk, running.signal, net)
    }
    return this.#chain(slot, answer, running.signal)
      .catch((e) =>
        this.#add({
          role: 'note',
          text: running.signal.aborted
            ? '답을 멈췄습니다.'
            : `${explain(e)}${e instanceof AiError ? '' : ' 아래 빠른 버튼은 AI 없이도 됩니다.'}`,
          ...(!running.signal.aborted && fast && careful && { retry: { text, precise: !precise } }),
        }),
      )
      .finally(() => {
        this.#running = undefined
        this.#step = undefined
        if (!this.#closed) this.#d.onChat()
      })
  }

  #tell(step: string) {
    this.#step = step
    if (!this.#closed) this.#d.onChat()
  }

  /** AI 없이 진단한다. 인터넷이 끊겼거나 AI 가 답하는 중이어도 된다 */
  async diagnose(who: Who, raw: QuickPick, target = '') {
    needRole(who)
    if (!Object.hasOwn(SYMPTOMS, String(raw?.symptom))) throw new Error('모르는 증상입니다.')
    const quick = {
      symptom: raw.symptom,
      place: PLACES.find((p) => p === raw.place) ?? '',
    } as const
    const c = this.#context(who, this.#settings.hideNames)
    const picked = String(target)
      .split(' ')
      .filter((id) => /^((ch|bus)\/\d\d|all|unsure)$/.test(id))
    const chosen = picked.join(' ')
    const names = picked
      .map((id) => ({ all: '전체', unsure: '잘 모르겠어요' })[id] ?? stripName(c.values, id))
      .join(' → ')
    const say = `${quickText(quick)}${names && `: ${names}`}`
    const { text, options, targets } = await diagnose(
      c,
      this.#d.limits(),
      quick.symptom,
      quick.place,
      chosen,
    )
    this.#add({ role: 'user', who: who.name, text: say })
    const rule = { quick, say, target: chosen, targets }
    if (options) this.#propose(text, { options, status: 'open' }, { rule })
    else this.#add({ role: 'ai', text, rule })
  }

  /** 채널 점검에서 찾은 것을 카드로 띄운다. 만들 수 없으면 이유를 알린다 */
  async suggest(who: Who, id: string, found: Issue) {
    needRole(who)
    const c = this.#context(who, this.#settings.hideNames)
    const { text, options } = await remedy(c, this.#d.limits(), id, found)
    if (!options) throw new Error(text)
    const say = `채널 점검 · ${stripName(c.values, id)}: ${ISSUES[found.what].name}`
    this.#add({ role: 'user', who: who.name, text: say })
    this.#propose(text, { options, status: 'open' }, {})
  }

  say(role: 'user' | 'ai', who: string, raw: unknown) {
    const text = String(raw ?? '')
      .trim()
      .slice(0, SAY_MAX)
    if (!text) throw new Error('보낼 글을 적어 주세요.')
    this.#add({ role, who, text })
  }

  /** 원격 지원이 쓰는 도구. 제안은 카드로만 뜨고 적용은 교회에서 누른다 */
  async support(call: Call, hide: boolean): Promise<{ text: string; error?: boolean }> {
    const out = await runTool(call, this.#context({ name: SUPPORT_NAME, role: 'volunteer' }, hide))
    // 되묻기 버튼은 교회의 AI 로 이어지므로 원격 지원은 글(say)로 묻는다
    if ('question' in out) return { text: '없는 도구입니다.', error: true }
    if (!('proposal' in out)) return out
    this.#propose('원격 지원에서 보낸 제안입니다.', out.proposal, { who: SUPPORT_NAME })
    return { text: `교회 화면에 제안 카드를 띄웠습니다(대화 ${this.#lastId}번).` }
  }

  /** 변경 요약을 한 단락으로 다시 쓴다. facts 는 이름을 뺄지 받아 글을 만든다 */
  async rewrite(facts: (hide: boolean) => string): Promise<string> {
    const slot = this.#settings.fast ?? this.#settings.precise
    if (!slot) throw new Error('설정에서 AI 모델을 먼저 골라 주세요.')
    try {
      const write = async (slot: AiSlot) => {
        const next = this.#start(slot, {
          system:
            '너는 교회 방송실의 음향 도우미다. 예배 동안 믹서에서 바뀐 내용을 다음 봉사자에게 넘기는 글을 쓴다. 한국어 존댓말, 쉬운 일상어, 한 단락으로 다섯 문장 안팎. 적힌 사실만 쓰고 원인을 지어내지 않는다. 다음에 확인할 것이 있으면 마지막에 한 문장으로 적는다. 표나 마크다운 기호를 쓰지 않는다.',
          history: [{ role: 'user', text: facts(this.#settings.hideNames) }],
          tools: [],
          signal: AbortSignal.timeout(60_000),
        })
        const { text } = await next()
        if (!text.trim()) throw new SkipError(EMPTY)
        return text.trim()
      }
      return await this.#chain(slot, write)
    } catch (e) {
      throw new Error(explain(e))
    }
  }

  #context(who: Who, hideNames: boolean): Context {
    const { client, strips, analysis, alerts, engine } = this.#d
    const mixer = client()
    const real: Values = Object.fromEntries(mixer?.values ?? [])
    return {
      connected: mixer?.status.phase === 'ready',
      real,
      values: naming(real, strips(), hideNames),
      strips: strips(),
      analysis: analysis(),
      alerts: alerts(),
      engine,
      who,
      hideNames,
    }
  }

  async #answer(who: Who, slot: AiSlot, talk: ChatItem[], signal: AbortSignal, net: Net) {
    const hide = this.#settings.hideNames
    const { model } = slot
    const c = this.#context(who, hide)
    const { clean, asNumbers } = this.#hider(hide ? c.real : undefined)
    const { gear, symptoms } = this.#d.church()
    const next = this.#start(slot, {
      system: systemPrompt({
        service: this.#d.engine.service,
        hidden: c.hideNames,
        limits: this.#d.limits(),
        strips: usedStrips(c.real, c.strips, c.hideNames),
        note: c.hideNames ? '' : this.#settings.note,
        // 이름을 숨겨도 장비와 증상 사전은 보낸다(사용자 결정). 채널 이름만 번호로 바꾼다
        gear: asNumbers(gear),
        ours: symptoms.map((s) => ({ say: asNumbers(s.say), todo: asNumbers(s.todo) })),
        past: this.#past().map(
          ({ at, say, title, items, outcome }) =>
            `${new Date(at).toLocaleDateString('sv')} "${asNumbers(say)}" → ${clean(title)} (${movesText(items)}): ${FELT[outcome]}`,
        ),
      }),
      history: this.#history(talk, JSON.stringify(overview(c)), clean, asNumbers),
      tools: TOOLS,
      signal,
      net,
    })
    let results: Result[] | undefined
    let said = ''
    for (let round = 0; round < ROUNDS; round++) {
      const r = await next(results)
      signal.throwIfAborted()
      said = r.text.trim() || said
      if (!r.calls.length) {
        if (!said) throw new SkipError(EMPTY)
        return this.#add({ role: 'ai', text: said, model })
      }
      results = []
      for (const call of r.calls) {
        const out = await runTool(call, this.#context(who, hide))
        signal.throwIfAborted()
        if ('proposal' in out) return this.#propose(said, out.proposal, { model })
        if ('question' in out)
          return this.#add({ role: 'ai', text: out.question, choices: out.choices, model })
        results.push({ id: call.id, name: call.name, text: out.text, error: out.error === true })
      }
      const read = [...new Set(r.calls.flatMap((x) => READ[x.name] ?? []))]
      this.#tell(
        read.length
          ? `읽은 것(${read.join('·')})을 보고 생각하는 중`
          : '안전 규칙에 맞게 답을 고치는 중',
      )
    }
    throw new AiError('AI가 답을 정리하지 못했습니다. 조금 더 자세히 물어봐 주세요.')
  }

  /** secret 을 주면 clean 은 채널 이름을 지우고(프로그램과 AI 가 쓴 글), asNumbers 는 번호로 바꾼다(사람이 쓴 글) */
  #hider(secret?: Values) {
    const names = secret
      ? [
          ...this.#d.strips().map((s) => s.name),
          ...Object.entries(secret).flatMap(([a, v]) =>
            a.endsWith('/config/name') ? [String(v)] : [],
          ),
        ]
          .filter(Boolean)
          .toSorted((a, b) => b.length - a.length)
      : []
    const clean = (text: string) => names.reduce((t, n) => t.replaceAll(n, ''), text)
    const asNumbers = secret ? numbering(secret, this.#d.strips()) : (text: string) => text
    return { clean, asNumbers }
  }

  // shortcut: 오래된 대화는 요약하지 않고 뺀다. 앞 이야기를 잊는 일이 잦으면 요약을 붙인다
  #history(
    items: ChatItem[],
    state: string,
    clean: (text: string) => string,
    asNumbers: (text: string) => string,
  ) {
    const talk = items.filter((i) => i.role !== 'note')
    const asked = talk.flatMap((i, n) => (i.role === 'user' ? [n] : []))
    // 지난주 대화를 오늘 일로 알고 답하지 않게 한다. 지금 질문은 늘 보낸다
    const today = asked.filter((n) => talk[n].at > Date.now() - HISTORY_MS)
    const recent = talk.slice(today.at(-HISTORY_TURNS) ?? today[0] ?? asked.at(-1))
    return recent.map((i, n) => {
      // 빠른 버튼으로 보낸 질문은 프로그램이 이름을 넣어 쓴 글이다
      const typed = i.role === 'user' && !recent[n + 1]?.rule
      const parts = [typed ? asNumbers(i.text) : clean(i.text)]
      if (i.choices) parts.push(clean(`(버튼: ${i.choices.join(' / ')})`))
      if (i.proposal) parts.push(clean(proposalText(i.proposal)))
      if (n === recent.length - 1) parts.push(`[지금 상태] ${state}`)
      return {
        role: i.role === 'user' ? ('user' as const) : ('assistant' as const),
        text: parts.filter(Boolean).join('\n'),
      }
    })
  }

  // ── 제안 카드 ──

  #propose(text: string, proposal: Proposal, from: Pick<ChatItem, 'rule' | 'model' | 'who'>) {
    this.#add({ role: 'ai', text, proposal, ...from })
    // 검사한 뒤 카드를 띄우기까지 사이에 바뀌었을 수 있다
    this.changed(Object.fromEntries(this.#d.client()?.values ?? []))
  }

  #open(id: number): Proposal {
    const p = this.#items.find((i) => i.id === id)?.proposal
    if (!p) throw new Error('제안을 찾을 수 없습니다.')
    if (this.#applying.has(id)) throw new Error('이미 적용하는 중입니다.')
    if (p.status === 'expired') throw new Error('그사이 값이 바뀐 제안입니다. 다시 물어봐 주세요.')
    if (p.status !== 'open') throw new Error(`이미 처리한 제안입니다${p.by ? `(${p.by})` : ''}.`)
    return p
  }

  async apply(
    who: Who,
    id: number,
    option: number,
    half: boolean,
    confirmed: boolean,
  ): Promise<ChangeResult> {
    const o = this.#open(id).options[option]
    if (!o || (half && !o.canHalve)) throw new Error('고를 수 없는 선택지입니다.')
    this.#applying.add(id)
    if (o.scene)
      try {
        const r = await this.#d.engine.scene(who, o.scene, 'proposal', confirmed)
        // log 를 남기지 않아 되돌리기와 「들어 보니 어떤가요?」가 뜨지 않는다. 씬은 되돌리기로 돌아오지 않는다
        if (r.ok) this.#update(id, { status: 'applied', chosen: option, by: who.name })
        return r
      } finally {
        this.#applying.delete(id)
      }
    const values = this.#context(who, false).values
    const before = listen(
      this.#d.analysis(),
      metersOf(
        values,
        o.items.map((i) => i.address),
      ),
    )
    try {
      const r = await this.#d.engine.apply({
        who,
        source: 'proposal',
        reason: `${o.title}${half ? ' (절반)' : ''}`,
        items: o.items.map((i) => ({
          address: i.address,
          value: half ? halfway(i.address, i.from, i.to) : i.to,
        })),
        expected: new Map(o.items.map((i) => [i.address, i.from])),
        copy: o.copy,
        confirmed,
      })
      if (r.ok) {
        this.#update(id, {
          status: half ? 'half' : 'applied',
          chosen: option,
          by: who.name,
          log: r.entry?.id,
        })
        if (r.entry) this.#recheck(id, r.entry.id, values, before)
      }
      return r
    } finally {
      this.#applying.delete(id)
      this.changed(Object.fromEntries(this.#d.client()?.values ?? []))
    }
  }

  /** 몇 초 뒤 소리를 다시 재서 카드에 적는다. 사람은 버튼을 누르고 나면 미터를 보지 않는다 */
  #recheck(id: number, log: number, values: Values, before: Heard) {
    const look = () => {
      if (this.#closed || !this.#items.some((i) => i.id === id)) return
      const undone = this.#d.db.sql.prepare('SELECT undone FROM change_log WHERE id = ?').get(log)
      if (undone?.undone) return
      const after = listen(
        this.#d.analysis(),
        before.levels.map(([m]) => m),
      )
      this.#update(id, { check: compare(values, before, after) })
    }
    setTimeout(look, this.#d.recheckMs ?? RECHECK_MS).unref()
  }

  reject(who: Who, id: number) {
    needRole(who)
    this.#open(id)
    this.#update(id, { status: 'rejected', by: who.name })
  }

  saveOutcome(who: Who, id: number, outcome: Felt) {
    needRole(who)
    const n = this.#items.findIndex((i) => i.id === id)
    const p = this.#items[n]?.proposal
    if (!p?.log || !['better', 'more', 'same', 'worse'].includes(outcome))
      throw new Error('적용한 제안이 아닙니다.')
    this.#update(id, { outcome })
    const { title, items } = p.options[p.chosen!]
    const past: Past = {
      say: this.#items.slice(0, n).findLast((i) => i.role === 'user')?.text ?? '',
      title,
      items: items.map((i) => ({
        ...i,
        to: p.status === 'half' ? halfway(i.address, i.from, i.to) : i.to,
      })),
      outcome,
    }
    // 새 대화를 시작하면 대화는 지워지므로 따로 남긴다
    try {
      this.#d.db.sql
        .prepare('INSERT OR REPLACE INTO outcomes (log, at, data) VALUES (?, ?, ?)')
        .run(p.log, Date.now(), JSON.stringify(past))
    } catch (e) {
      this.#d.log('save-fail', { error: String(e) })
    }
  }
  /** 사람이 알려 준 지난 결과, 최근 것부터 */
  #past = (): (Past & { at: number })[] =>
    this.#d.db.sql
      .prepare('SELECT at, data FROM outcomes WHERE at > ? ORDER BY at DESC LIMIT ?')
      .all(Date.now() - PAST_MS, PAST)
      .map((r) => ({ ...JSON.parse(String(r.data)), at: r.at }))

  /** 믹서 값이 바뀌었을 때: 그 값을 바탕으로 한 카드는 다시 확인해야 한다 */
  changed(values: Values) {
    for (const { id, proposal } of this.#items) {
      if (proposal?.status !== 'open' || this.#applying.has(id)) continue
      const moved = proposal.options.some((o) =>
        o.items.some((i) => {
          const now = values[i.address]
          return now !== undefined && !looksSame(i.address, i.from, now)
        }),
      )
      if (moved) this.#update(id, { status: 'expired' })
    }
  }

  expireAll() {
    for (const { id, proposal } of this.#items)
      if (proposal?.status === 'open') this.#update(id, { status: 'expired' })
  }

  close() {
    this.#closed = true
    this.#running?.abort()
  }
}
