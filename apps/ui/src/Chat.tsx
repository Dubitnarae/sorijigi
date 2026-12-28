import { useEffect, useRef, useState } from 'react'
import { GUIDES, lessons, TROUBLES } from '../../../packages/shared/learn.ts'
import { named, some, stripName } from '../../../packages/shared/labels.ts'
import {
  isFree,
  membersOf,
  type ChatItem,
  type Proposal,
  type ProposalOption,
} from '../../../packages/shared/mixer.ts'
import { Guide } from './Guide.tsx'
import { Change } from './History.tsx'
import { Quick } from './Report.tsx'
import { SupportSay } from './Support.tsx'
import { api, applyProposal, tryCall, undo, useStore } from './store.ts'

const STATUS = {
  open: '',
  applied: '적용했습니다',
  half: '절반만 적용했습니다',
  rejected: '거절했습니다',
  expired: '그사이 값이 바뀌어 다시 확인이 필요합니다. 다시 물어봐 주세요.',
}
const FELT = {
  better: '좋아졌어요',
  more: '조금 나아졌어요',
  same: '그대로예요',
  worse: '더 나빠졌어요',
}

type ResultProps = {
  id: number
  p: Proposal
  rule: ChatItem['rule']
  precise: boolean
  askAi: boolean
}
/** 적용한 뒤: 모자라면 그대로 두고 한 번 더, 나아지지 않았으면 되돌리고 다시 묻는다 */
function Result({ id, p, rule, precise, askAi }: ResultProps) {
  const undone = useStore((s) => s.log.find((e) => e.id === p.log)?.undone)
  if (p.outcome) return <p className="dim">결과: {FELT[p.outcome]}</p>
  if (undone) return <p className="dim">되돌렸습니다.</p>
  if (!p.log) return null
  const again = async (outcome: 'same' | 'worse') => {
    if (!(await undo(p.log!))) return
    await tryCall(api.saveOutcome(id, outcome))
    if (!askAi) return
    const felt = outcome === 'same' ? '그대로예요' : '더 나빠졌어요'
    await tryCall(api.ask(`적용해 봤는데 ${felt}. 되돌렸으니 다른 방법을 찾아 주세요.`, precise))
  }
  const more = async () => {
    const next = rule
      ? api.diagnose(rule.quick, rule.target)
      : api.ask(
          '적용해 봤는데 조금 나아졌지만 모자라요. 되돌리지 않았으니 지금 값에서 한 번 더 제안해 주세요.',
          precise,
        )
    // 묻지 못했으면 다시 누를 수 있게 둔다
    if (await tryCall(next.then(() => true))) await tryCall(api.saveOutcome(id, 'more'))
  }
  const undoing = askAi ? '되돌리고 다시 찾기' : '되돌리기'
  return (
    <div className="felt">
      <span>들어 보니 어떤가요?</span>
      <button onClick={() => tryCall(api.saveOutcome(id, 'better'))}>좋아졌어요</button>
      {(rule || askAi) && <button onClick={more}>조금 나아졌어요, 한 번 더</button>}
      <button onClick={() => again('same')}>그대로예요({undoing})</button>
      <button onClick={() => again('worse')}>더 나빠졌어요({undoing})</button>
      {(rule || askAi) && (
        <small className="dim">
          한 번 더는 30초쯤 듣고 누르세요. 30초 동안 바꿀 수 있는 폭이 정해져 있습니다. 급하면 믹서
          본체에서 조절하세요.
        </small>
      )}
    </div>
  )
}

/** 배우기 모드: 이 카드가 만지는 것이 무엇인지 */
function Lessons({ o }: { o: ProposalOption }) {
  return (
    <div className="lessons">
      {lessons(o.items.map((i) => i.address)).map((l) => (
        <p key={l.title}>
          <b>{l.title}</b> {l.text}{' '}
          <a href={l.link} target="_blank" rel="noreferrer">
            소리길에서 더 보기
          </a>
        </p>
      ))}
    </div>
  )
}

/** DCA 나 뮤트 그룹이면 누가 함께 바뀌는지 */
function Members({ address }: { address: string }) {
  const [, dca, mute] = address.match(/^\/dca\/(\d)|^\/config\/mute\/(\d)/) ?? []
  const who = useStore((s) => {
    if (!dca && !mute) return ''
    const values = named(s.values, s.shared.strips)
    const list = membersOf(values, dca ? 'dca' : 'mute', Number(dca ?? mute))
    return some(list.map((id) => stripName(values, id)))
  })
  return who && <small className="dim">함께 바뀜: {who}</small>
}

/** 여러 채널을 바꾸는 카드에서 바로 보이는 줄 수 */
const SHOWN = 8
type OptionProps = {
  id: number
  n: number
  o: ProposalOption
  proposal: Proposal
  learn: boolean
}
function Option({ id, n, o, proposal, learn }: OptionProps) {
  const [busy, setBusy] = useState(false)
  const ready = useStore((s) => s.online && s.status?.phase === 'ready')
  const support = useStore((s) => s.me?.support)
  const open = proposal.status === 'open'
  const apply = async (half: boolean) => {
    setBusy(true)
    const done = await applyProposal(id, n, half)
    setBusy(false)
    // 카드 아래에 생기는 「들어 보니 어떤가요?」가 칸 밖에 남지 않게 한다
    if (done)
      requestAnimationFrame(() =>
        root.current?.closest('li')?.querySelector('.felt')?.scrollIntoView({ block: 'nearest' }),
      )
  }
  const root = useRef<HTMLElement>(null)
  const line = (i: ProposalOption['items'][number]) => (
    <div key={i.address}>
      <Change address={i.address} from={i.from} to={i.to} />
      <Members address={i.address} />
    </div>
  )
  const skipped = proposal.chosen !== undefined && proposal.chosen !== n
  return (
    <section ref={root} className={`option ${open ? '' : 'closed'} ${skipped ? 'dim' : ''}`}>
      <h4>
        {proposal.options.length > 1 && `${'ABC'[n]}. `}
        {o.title}
      </h4>
      {o.items.slice(0, SHOWN).map(line)}
      {o.items.length > SHOWN && (
        <details>
          <summary>나머지 {o.items.length - SHOWN}개 모두 보기</summary>
          {o.items.slice(SHOWN).map(line)}
        </details>
      )}
      <p>{o.reason}</p>
      <p className="dim">적용하면: {o.effect}</p>
      <p className={o.caution ? 'warn' : 'dim'}>위험도: {o.caution ? '주의' : '낮음'}</p>
      {learn && <Lessons o={o} />}
      {open && !support && (
        <div className="banks">
          <button className="primary" disabled={busy || !ready} onClick={() => apply(false)}>
            {busy ? '적용하는 중…' : '적용'}
          </button>
          {o.canHalve && (
            <button disabled={busy || !ready} onClick={() => apply(true)}>
              절반만 적용
            </button>
          )}
        </div>
      )}
    </section>
  )
}

type ItemProps = {
  i: ChatItem
  last: boolean
  precise: boolean
  ai: boolean
  learn: boolean
  onGuide: (id: string) => void
}
function Item({ i, last, precise, ai, learn, onGuide }: ItemProps) {
  const p = i.proposal
  const support = useStore((s) => s.me?.support)
  const { rule } = i
  return (
    <li className={`say ${i.role}`}>
      {i.who && <small className="dim">{i.who}</small>}
      {rule && <small className="dim">AI 없이 진단</small>}
      {i.model && <small className="dim">{i.model}</small>}
      {i.text && <p>{i.text}</p>}
      {rule?.targets && (
        <div className="banks">
          {rule.targets.map((t) => (
            <button
              key={t.id}
              disabled={!last}
              onClick={() => tryCall(api.diagnose(rule.quick, t.id))}
            >
              {t.label}
            </button>
          ))}
        </div>
      )}
      {i.choices && !support && (
        <div className="banks">
          {i.choices.map((c) => (
            <button key={c} disabled={!last} onClick={() => tryCall(api.ask(c, precise))}>
              {c}
            </button>
          ))}
        </div>
      )}
      {i.retry && last && !support && (
        <button onClick={() => tryCall(api.ask(i.retry!.text, i.retry!.precise))}>
          {i.retry.precise ? '꼼꼼한' : '빠른'} 모델로 다시 물어보기
        </button>
      )}
      {p && (
        <>
          <div className="options">
            {p.options.map((o, n) => (
              <Option key={n} id={i.id} n={n} o={o} proposal={p} learn={learn} />
            ))}
          </div>
          {p.status === 'open' ? (
            support ? (
              <p className="dim">교회에서 적용을 누르기를 기다리는 중입니다.</p>
            ) : (
              <button onClick={() => tryCall(api.rejectProposal(i.id))}>거절</button>
            )
          ) : (
            <p className={p.status === 'expired' ? 'warn' : 'dim'}>
              {STATUS[p.status]}
              {p.by && ` · ${p.by}`}
            </p>
          )}
          {p.check && (
            <p className={p.check.bad ? 'warn' : 'dim'}>
              적용하고 다시 재 보니 — {p.check.text}
              {!p.check.bad && ' (말과 음악에 따라 달라지니 귀로도 확인하세요)'}
            </p>
          )}
          {(p.status === 'applied' || p.status === 'half') && !support && (
            <Result id={i.id} p={p} rule={rule} precise={precise} askAi={ai && !rule} />
          )}
        </>
      )}
      {rule && !rule.targets && GUIDES[rule.quick.symptom] && (
        <button onClick={() => onGuide(GUIDES[rule.quick.symptom]!)}>
          직접 확인할 것 차례로 보기
        </button>
      )}
      {rule && !rule.targets && ai && last && (
        <button onClick={() => tryCall(api.ask(rule.say, precise))}>AI에게 물어보기</button>
      )}
    </li>
  )
}

const SLOW_MS = 10_000

/** 기다린 시간. 멈춘 것이 아니라는 것을 보인다. 화면 읽기 프로그램이 초마다 읽지 않게 숨긴다 */
function Waited() {
  const [seconds, setSeconds] = useState(0)
  useEffect(() => {
    const start = Date.now()
    const timer = setInterval(() => setSeconds(Math.round((Date.now() - start) / 1000)), 1000)
    return () => clearInterval(timer)
  }, [])
  return <span aria-hidden="true"> {seconds}초</span>
}

export function Chat({ shown, onSettings }: { shown: boolean; onSettings: () => void }) {
  const { items, busy, step, spent } = useStore((s) => s.chat)
  const ai = useStore((s) => s.shared.ai)
  const [text, setText] = useState('')
  const [careful, setCareful] = useState(false)
  /** 펼친 문제 해결 안내. n 은 같은 안내를 다시 열어도 처음부터 하게 한다 */
  const [guide, setGuide] = useState<{ id: string; n: number }>()
  const openGuide = (id: string) => setGuide((g) => ({ id, n: (g?.n ?? 0) + 1 }))
  const [learn, setLearn] = useState(() => localStorage.getItem('learn') === 'on')
  const service = useStore((s) => s.shared.service)
  // 한 칸만 정해 두었으면 그 칸을 쓴다. 예배 중에는 빠른 쪽이 먼저
  const precise = ai.fast ? careful && !!ai.precise && !service : !!ai.precise
  const end = useRef<HTMLLIElement>(null)
  const quick = useRef<HTMLDetailsElement>(null)
  /** 답이 빠른 버튼에 밀려 안 보이지 않게 접는다 */
  const fold = () => void (quick.current!.open = false)
  const lastId = items.at(-1)?.id
  // 답은 첫머리부터 읽게 한다. 끝에 맞추면 카드의 제목과 바뀌는 값이 가려지고 「적용」만 보인다.
  // shown 은 좁은 화면에서 대화 탭을 열 때
  useEffect(() => {
    if (busy) end.current?.scrollIntoView({ block: 'end' })
    else end.current?.previousElementSibling?.scrollIntoView({ block: 'start' })
  }, [lastId, busy, shown])

  // 급할 때 AI 만 기다리지 않게 한다
  const [slow, setSlow] = useState(false)
  useEffect(() => {
    if (!busy) return
    const timer = setTimeout(() => {
      setSlow(true)
      quick.current!.open = true
    }, SLOW_MS)
    return () => {
      clearTimeout(timer)
      setSlow(false)
    }
  }, [busy])

  const send = async () => {
    const question = text.trim()
    if (!question || busy) return
    setText('')
    // 받아 주지 않았으면 쓴 글을 돌려준다
    if ((await tryCall(api.ask(question, precise).then(() => true))) !== true) setText(question)
  }
  const slot = precise ? ai.precise : ai.fast
  const ready = !!(ai.fast || ai.precise)
  const admin = useStore((s) => s.me?.role === 'admin')
  const support = useStore((s) => s.me?.support)
  return (
    <aside className="chat" aria-label="도우미">
      <header>
        <strong>도우미</strong>
        <span className="push" />
        <button
          aria-pressed={learn}
          title="제안 카드마다 무엇을 왜 만지는지 설명을 붙입니다"
          onClick={() => {
            localStorage.setItem('learn', learn ? 'off' : 'on')
            setLearn(!learn)
          }}
        >
          배우기
        </button>
        {!support && (
          <button disabled={busy || !items.length} onClick={() => tryCall(api.newChat())}>
            새 대화
          </button>
        )}
      </header>
      <ul role="log" aria-live="polite">
        {!items.length && (
          <li className="dim">
            {ready
              ? '어떤 소리가 불편한지 적거나 아래 버튼을 눌러 주세요. 예: “보컬이 잘 안 들려요”.'
              : '어떤 소리가 불편한지 아래 버튼을 눌러 주세요.'}{' '}
            버튼은 인터넷이 없어도 됩니다. 제안만 하고, 적용은 직접 누를 때만 됩니다.
          </li>
        )}
        {items.map((i, n) => (
          <Item
            key={i.id}
            i={i}
            last={n === items.length - 1 && !busy}
            precise={precise}
            ai={ready && !support}
            learn={learn}
            onGuide={openGuide}
          />
        ))}
        {busy && (
          <li className="say ai">
            <p>
              {step ?? '살펴보는 중'}…
              <Waited />
              {slow && ' 급하면 아래 빠른 버튼을 누르세요. AI를 기다리지 않아도 됩니다.'}
            </p>
            {!support && <button onClick={() => tryCall(api.stopAi())}>멈추기</button>}
          </li>
        )}
        <li ref={end} />
      </ul>
      {guide && <Guide key={guide.n} id={guide.id} onClose={() => setGuide(undefined)} />}
      {/* AI 가 답하는 중이거나 실패해도 바로 쓸 수 있게 늘 둔다 */}
      <details ref={quick} open={!items.length || items.at(-1)?.role === 'note'}>
        <summary>{items.length ? '다른 증상 누르기' : '빠른 버튼'}(AI 없이 진단)</summary>
        <Quick
          onPick={(q) => {
            fold()
            void tryCall(api.diagnose(q))
          }}
        />
        <p className="dim">직접 확인하며 차례로 풀기</p>
        <div className="guides">
          {TROUBLES.map((t) => (
            <button
              key={t.id}
              onClick={() => {
                fold()
                openGuide(t.id)
              }}
            >
              {t.title}
            </button>
          ))}
        </div>
      </details>
      {support ? (
        <SupportSay />
      ) : ready ? (
        <form
          onSubmit={(e) => {
            e.preventDefault()
            void send()
          }}
        >
          <textarea
            value={text}
            rows={2}
            maxLength={500}
            aria-label="질문"
            placeholder="증상을 적어 주세요"
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              // 한글을 조합하는 중의 Enter 는 글자를 끝내는 것이다
              if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing) return
              e.preventDefault()
              void send()
            }}
          />
          <div className="banks">
            {ai.fast && ai.precise && !service && (
              <label>
                <input
                  type="checkbox"
                  checked={careful}
                  onChange={(e) => setCareful(e.target.checked)}
                />{' '}
                꼼꼼하게
              </label>
            )}
            <span className="push" />
            <button className="primary" disabled={busy || !text.trim()}>
              보내기
            </button>
          </div>
          <small className={spent >= ai.monthlyLimit * 0.8 ? 'warn' : 'dim'}>
            {slot?.model}
            {slot && isFree(slot) && '(무료)'} · 이번 달 ${spent.toFixed(2)} / ${ai.monthlyLimit}
          </small>
        </form>
      ) : (
        <div className="form">
          <p>글로 묻는 AI를 쓰려면 {admin ? '' : '관리자가 '}API 키와 모델을 먼저 정해야 합니다.</p>
          {admin && (
            <button className="primary" onClick={onSettings}>
              설정 열기
            </button>
          )}
        </div>
      )}
    </aside>
  )
}
