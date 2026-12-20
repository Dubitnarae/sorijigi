// AI 대화: 질문을 받아 도구를 오가며 답이나 제안 카드를 만든다. 적용은 사람이 누를 때 변경 엔진이 한다.
import {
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
  SYMPTOMS,
  type Provider,
  type QuickPick,
  type StripInfo,
  type Values,
  type Who,
} from '../../../../packages/shared/mixer.ts'
import { stripName } from '../../../../packages/shared/labels.ts'
import type { Db } from '../db/db.ts'
import { looksSame, type ChangeEngine } from '../engine/engine.ts'
import { halfway } from '../engine/rules.ts'
import type { X32Client } from '../mixer/client.ts'
import type { Analysis } from '../state/analysis.ts'
import { diagnose } from './diagnose.ts'
import { systemPrompt } from './prompt.ts'
import { ADAPTERS, AiError, explain, type Reply, type Result } from './providers.ts'
import {
  naming,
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
const NO_AI: AiSettings = {
  fast: null,
  precise: null,
  monthlyLimit: 10,
  hideNames: false,
  note: '',
}
const NOTE_MAX = 1000

/** 키를 저장할 때 잠그고 쓸 때 푼다(Electron safeStorage) */
export type Secret = { seal: (text: string) => string; open: (sealed: string) => string }
type Deps = {
  db: Db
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
  /** 지금 적용하고 있는 카드. 두 번 누르거나, 우리가 쓴 값 때문에 만료되지 않게 한다 */
  #applying = new Set<number>()

  constructor(deps: Deps) {
    this.#d = deps
    this.#settings = { ...NO_AI, ...JSON.parse(deps.db.getSetting('ai') ?? 'null') }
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
    (Object.keys(PROVIDERS) as Provider[]).filter((p) => this.#d.db.getSetting(`aiKey.${p}`))
  chat = (): Chat => ({ items: this.#items, busy: !!this.#running, spent: this.#spent() })

  save(s: AiSettings) {
    if (typeof s?.monthlyLimit !== 'number' || !(s.monthlyLimit >= 0 && s.monthlyLimit <= 10_000))
      throw new Error('월 한도는 0–10,000달러 사이로 적어 주세요.')
    this.#settings = {
      fast: s.fast && checkSlot(s.fast),
      precise: s.precise && checkSlot(s.precise),
      monthlyLimit: s.monthlyLimit,
      hideNames: s.hideNames === true,
      note: String(s.note ?? '')
        .trim()
        .slice(0, NOTE_MAX),
    }
    this.#d.db.setSetting('ai', JSON.stringify(this.#settings))
  }

  saveKey(provider: Provider, key: string) {
    if (!isProvider(provider)) throw new Error('모르는 AI 회사입니다.')
    const clean = String(key ?? '').trim()
    // HTTP 머리글에 들어가므로 한글이나 줄바꿈이 섞이면 안 된다
    if (!/^[\x21-\x7e]{0,500}$/.test(clean)) throw new Error('API 키를 다시 복사해 주세요.')
    this.#d.db.setSetting(`aiKey.${provider}`, clean && this.#d.secret.seal(clean))
  }

  #key(provider: Provider): string {
    const sealed = this.#d.db.getSetting(`aiKey.${provider}`)
    if (!sealed) throw new AiError(`설정에서 ${PROVIDERS[provider]}의 API 키를 넣어 주세요.`)
    try {
      return this.#d.secret.open(sealed)
    } catch {
      throw new AiError('저장한 API 키를 읽지 못했습니다. 설정에서 키를 다시 넣어 주세요.')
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
    const { baseURL, db } = this.#d
    const next = ADAPTERS[provider].start({ ...ask, key: this.#key(provider), model, baseURL })
    return async (results?: Result[]): Promise<Reply> => {
      if (this.#spent() >= this.#settings.monthlyLimit)
        throw new AiError(
          '이번 달 AI 요금 한도를 다 썼습니다. 설정에서 한도를 올리거나 직접 조작해 주세요.',
        )
      const r = await next(results)
      const cost = (r.usage.input * price[0] + r.usage.output * price[1]) / 1e6
      db.sql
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

  /** 이번 달에 쓴 요금 USD */
  #spent(): number {
    const now = new Date()
    const r = this.#d.db.sql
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
    this.#d.db.sql.prepare('DELETE FROM chat WHERE id < ?').run(this.#items[0].id)
    this.#d.onChat()
  }
  #store(item: ChatItem) {
    this.#d.db.sql
      .prepare('INSERT OR REPLACE INTO chat (id, data) VALUES (?, ?)')
      .run(item.id, JSON.stringify(item))
  }
  #update(id: number, patch: Partial<Proposal>) {
    this.#items = this.#items.map((i) =>
      i.id === id ? { ...i, proposal: { ...i.proposal!, ...patch } } : i,
    )
    const item = this.#items.find((i) => i.id === id)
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
    const slot = precise ? careful : fast
    if (!slot) throw new Error('설정에서 AI 모델을 먼저 골라 주세요.')
    const other = precise ? fast : careful

    const running = (this.#running = new AbortController())
    this.#add({ role: 'user', who: who.name, text })
    return this.#answer(who, slot, running.signal)
      .catch((e) =>
        this.#add({
          role: 'note',
          text: running.signal.aborted ? '답을 멈췄습니다.' : explain(e),
          ...(!running.signal.aborted && other && { retry: { text, precise: !precise } }),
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
    const c = this.#context(who)
    const picked = String(target)
      .split(' ')
      .filter((id) => /^(ch|bus)\/\d\d$/.test(id))
    const names = picked.map((id) => stripName(c.values, id)).join(' → ')
    const say = `${quickText(quick)}${names && `: ${names}`}`
    const { text, options, targets } = await diagnose(
      c,
      this.#d.limits(),
      quick.symptom,
      quick.place,
      picked.join(' '),
    )
    this.#add({ role: 'user', who: who.name, text: say })
    const rule = { quick, say, targets }
    if (options) this.#propose(text, { options, status: 'open' }, rule)
    else this.#add({ role: 'ai', text, rule })
  }

  /** 변경 요약을 한 단락으로 다시 쓴다 */
  async rewrite(facts: string): Promise<string> {
    const slot = this.#settings.fast ?? this.#settings.precise
    if (!slot) throw new Error('설정에서 AI 모델을 먼저 골라 주세요.')
    try {
      const next = this.#start(slot, {
        system:
          '너는 교회 방송실의 음향 도우미다. 예배 동안 믹서에서 바뀐 내용을 다음 봉사자에게 넘기는 글을 쓴다. 한국어 존댓말, 쉬운 일상어, 한 단락으로 다섯 문장 안팎. 적힌 사실만 쓰고 원인을 지어내지 않는다. 다음에 확인할 것이 있으면 마지막에 한 문장으로 적는다. 표나 마크다운 기호를 쓰지 않는다.',
        history: [{ role: 'user', text: facts }],
        tools: [],
        signal: AbortSignal.timeout(60_000),
      })
      const { text } = await next()
      if (!text.trim()) throw new AiError('AI가 빈 답을 보냈습니다. 다시 해 주세요.')
      return text.trim()
    } catch (e) {
      throw new Error(explain(e))
    }
  }

  #context(who: Who): Context {
    const { client, strips, analysis, alerts, engine } = this.#d
    const mixer = client()
    const real: Values = Object.fromEntries(mixer?.values ?? [])
    const { hideNames } = this.#settings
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

  async #answer(who: Who, slot: AiSlot, signal: AbortSignal) {
    const c = this.#context(who)
    const next = this.#start(slot, {
      system: systemPrompt({
        service: this.#d.engine.service,
        limits: this.#d.limits(),
        strips: usedStrips(c.real, c.strips, c.hideNames),
        note: c.hideNames ? '' : this.#settings.note,
      }),
      history: this.#history(JSON.stringify(overview(c))),
      tools: TOOLS,
      signal,
    })
    let results: Result[] | undefined
    let said = ''
    for (let round = 0; round < ROUNDS; round++) {
      const r = await next(results)
      signal.throwIfAborted()
      said = r.text.trim() || said
      if (!r.calls.length) {
        if (!said) throw new AiError('AI가 빈 답을 보냈습니다. 다시 물어봐 주세요.')
        return this.#add({ role: 'ai', text: said })
      }
      results = []
      for (const call of r.calls) {
        const out = await runTool(call, this.#context(who))
        signal.throwIfAborted()
        if ('proposal' in out) return this.#propose(said, out.proposal)
        if ('question' in out)
          return this.#add({ role: 'ai', text: out.question, choices: out.choices })
        results.push({ id: call.id, name: call.name, text: out.text, error: out.error === true })
      }
    }
    throw new AiError('AI가 답을 정리하지 못했습니다. 조금 더 자세히 물어봐 주세요.')
  }

  // shortcut: 오래된 대화는 요약하지 않고 뺀다. 앞 이야기를 잊는 일이 잦으면 요약을 붙인다
  #history(state: string) {
    const talk = this.#items.filter((i) => i.role !== 'note')
    const asked = talk.flatMap((i, n) => (i.role === 'user' ? [n] : []))
    const recent = talk.slice(asked.at(-HISTORY_TURNS) ?? asked[0])
    return recent.map((i, n) => {
      const parts = [i.text]
      if (i.choices) parts.push(`(버튼: ${i.choices.join(' / ')})`)
      if (i.proposal) parts.push(proposalText(i.proposal))
      if (n === recent.length - 1) parts.push(`[지금 상태] ${state}`)
      return {
        role: i.role === 'user' ? ('user' as const) : ('assistant' as const),
        text: parts.filter(Boolean).join('\n'),
      }
    })
  }

  // ── 제안 카드 ──

  #propose(text: string, proposal: Proposal, rule?: ChatItem['rule']) {
    this.#add({ role: 'ai', text, proposal, ...(rule && { rule }) })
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
    if (!p?.log || !['better', 'same', 'worse'].includes(outcome))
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
