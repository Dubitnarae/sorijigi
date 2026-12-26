// AI 대화: 질문을 받아 도구를 오가며 답이나 제안 카드를 만든다. 적용은 사람이 누를 때 변경 엔진이 한다.
import {
  BACKUPS_MAX,
  isFree,
  PROVIDERS,
  type AiSettings,
  type AiSlot,
  type Alert,
  type ChangeResult,
  type Chat,
  type ChatItem,
  type Limits,
  type Outcome as Felt,
  type Proposal,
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
import type { ChangeEngine } from '../engine/engine.ts'
import { looksSame } from '../mixer/params.ts'
import { halfway } from '../engine/rules.ts'
import type { X32Client } from '../mixer/client.ts'
import type { Analysis } from '../state/analysis.ts'
import { diagnose } from './diagnose.ts'
import { systemPrompt } from './prompt.ts'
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
// 답하지 못한 모델은 1분 쉬고, 이어서 실패하면 2, 4, 8… 분으로 늘린다(하루 한도에 걸린 경우)
const REST_MS = 60_000
const REST_MAX_MS = 3600_000
/** 예배 중이거나 빠른 모델이면 오래 기다리느니 다음 모델에 묻는 편이 낫다 */
const HURRY_MS = 30_000
const EMPTY = 'AI가 빈 답을 보냈습니다. 다시 물어봐 주세요.'
const slotKey = (s: AiSlot) => `${s.provider}/${s.model}`

/** 키를 저장할 때 잠그고 쓸 때 푼다(Electron safeStorage) */
export type Secret = { seal: (text: string) => string; open: (sealed: string) => string }
type Deps = {
  /** 대화 */
  db: Db
  /** 키·모델·쓴 요금. 데모 모드에서도 실제 것을 쓴다 */
  appDb: Db
  log: Log['add']
  engine: ChangeEngine
  client: () => X32Client | undefined
  analysis: () => Analysis
  alerts: () => Alert[]
  strips: () => StripInfo[]
  limits: () => Limits
  secret: Secret
  /** 시험용 가짜 서버 주소 */
  baseURL?: string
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
  chat = (): Chat => ({ items: this.#items, busy: !!this.#running, spent: this.#spent() })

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
    const { baseURL, appDb, log } = this.#d
    const next = ADAPTERS[provider].start({ ...ask, key: this.#key(provider), model, baseURL })
    return async (results?: Result[]): Promise<Reply> => {
      const free = price[0] === 0 && price[1] === 0
      if (!free && this.#spent() >= this.#settings.monthlyLimit)
        throw new SkipError(
          '이번 달 AI 요금 한도를 다 썼습니다. 설정에서 한도를 올리거나 직접 조작해 주세요.',
        )
      const start = performance.now()
      const seconds = () => +((performance.now() - start) / 1000).toFixed(1)
      const r = await next(results).catch((e) => {
        const { status, message } = e as { status?: number; message?: string }
        log('ai-fail', { provider, model, seconds: seconds(), status, error: scrub(message) })
        throw e
      })
      log('ai', { provider, model, seconds: seconds(), ...r.usage, stop: r.stop })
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
    return this.#chain(slot, (s) => this.#answer(who, s, talk, running.signal, net), running.signal)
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
        if (!this.#closed) this.#d.onChat()
      })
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
          history: [{ role: 'user', text: facts(this.#settings.hideNames || isFree(slot)) }],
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
    const hide = this.#settings.hideNames || isFree(slot)
    const { model } = slot
    const c = this.#context(who, hide)
    const next = this.#start(slot, {
      system: systemPrompt({
        service: this.#d.engine.service,
        limits: this.#d.limits(),
        strips: usedStrips(c.real, c.strips, c.hideNames),
        note: c.hideNames ? '' : this.#settings.note,
      }),
      history: this.#history(talk, JSON.stringify(overview(c)), hide ? c.real : undefined),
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
    }
    throw new AiError('AI가 답을 정리하지 못했습니다. 조금 더 자세히 물어봐 주세요.')
  }

  // shortcut: 오래된 대화는 요약하지 않고 뺀다. 앞 이야기를 잊는 일이 잦으면 요약을 붙인다
  /** secret 을 주면 프로그램과 AI 가 쓴 글에서는 채널 이름을 지우고, 사람이 쓴 질문에서는 번호로 바꾼다 */
  #history(items: ChatItem[], state: string, secret?: Values) {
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
        confirmed,
      })
      if (r.ok)
        this.#update(id, {
          status: half ? 'half' : 'applied',
          chosen: option,
          by: who.name,
          log: r.entry?.id,
        })
      return r
    } finally {
      this.#applying.delete(id)
      this.changed(Object.fromEntries(this.#d.client()?.values ?? []))
    }
  }

  reject(who: Who, id: number) {
    needRole(who)
    this.#open(id)
    this.#update(id, { status: 'rejected', by: who.name })
  }

  saveOutcome(who: Who, id: number, outcome: Felt) {
    needRole(who)
    const p = this.#items.find((i) => i.id === id)?.proposal
    if (!p?.log || !['better', 'more', 'same', 'worse'].includes(outcome))
      throw new Error('적용한 제안이 아닙니다.')
    this.#update(id, { outcome })
  }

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
