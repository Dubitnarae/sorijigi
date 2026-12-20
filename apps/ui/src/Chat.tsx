import { useEffect, useRef, useState } from 'react'
import type { ChatItem, Proposal, ProposalOption } from '../../../packages/shared/mixer.ts'
import { Change } from './History.tsx'
import { Quick } from './Report.tsx'
import { api, applyProposal, tryCall, undo, useStore } from './store.ts'

const STATUS = {
  open: '',
  applied: '적용했습니다',
  half: '절반만 적용했습니다',
  rejected: '거절했습니다',
  expired: '그사이 값이 바뀌어 다시 확인이 필요합니다. 다시 물어봐 주세요.',
}
const FELT = { better: '좋아졌어요', same: '그대로예요', worse: '더 나빠졌어요' }

/** 적용한 뒤: 나아지지 않았으면 되돌리고 다시 묻는다 */
function Result({ id, p, precise }: { id: number; p: Proposal; precise: boolean }) {
  const undone = useStore((s) => s.log.find((e) => e.id === p.log)?.undone)
  if (p.outcome) return <p className="dim">결과: {FELT[p.outcome]}</p>
  if (undone) return <p className="dim">되돌렸습니다.</p>
  if (!p.log) return null
  const again = async (outcome: 'same' | 'worse') => {
    if (!(await undo(p.log!))) return
    await tryCall(api.saveOutcome(id, outcome))
    const felt = outcome === 'same' ? '그대로예요' : '더 나빠졌어요'
    await tryCall(api.ask(`적용해 봤는데 ${felt}. 되돌렸으니 다른 방법을 찾아 주세요.`, precise))
  }
  return (
    <div className="felt">
      <span>들어 보니 어떤가요?</span>
      <button onClick={() => tryCall(api.saveOutcome(id, 'better'))}>좋아졌어요</button>
      <button onClick={() => again('same')}>그대로예요(되돌리고 다시 찾기)</button>
      <button onClick={() => again('worse')}>더 나빠졌어요(되돌리고 다시 찾기)</button>
    </div>
  )
}

function Option(p: { id: number; n: number; o: ProposalOption; proposal: Proposal }) {
  const { id, n, o, proposal } = p
  const [busy, setBusy] = useState(false)
  const ready = useStore((s) => s.online && s.status?.phase === 'ready')
  const open = proposal.status === 'open'
  const apply = async (half: boolean) => {
    setBusy(true)
    await applyProposal(id, n, half)
    setBusy(false)
  }
  const skipped = proposal.chosen !== undefined && proposal.chosen !== n
  return (
    <section className={`option ${open ? '' : 'closed'} ${skipped ? 'dim' : ''}`}>
      <h4>
        {proposal.options.length > 1 && `${'ABC'[n]}. `}
        {o.title}
      </h4>
      {o.items.map((i) => (
        <Change key={i.address} address={i.address} from={i.from} to={i.to} />
      ))}
      <p>{o.reason}</p>
      <p className="dim">적용하면: {o.effect}</p>
      <p className={o.caution ? 'warn' : 'dim'}>위험도: {o.caution ? '주의' : '낮음'}</p>
      {open && (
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

function Item({ i, last, precise }: { i: ChatItem; last: boolean; precise: boolean }) {
  const p = i.proposal
  return (
    <li className={`say ${i.role}`}>
      {i.who && <small className="dim">{i.who}</small>}
      {i.text && <p>{i.text}</p>}
      {i.choices && (
        <div className="banks">
          {i.choices.map((c) => (
            <button key={c} disabled={!last} onClick={() => tryCall(api.ask(c, precise))}>
              {c}
            </button>
          ))}
        </div>
      )}
      {i.retry && last && (
        <button onClick={() => tryCall(api.ask(i.retry!.text, i.retry!.precise))}>
          {i.retry.precise ? '꼼꼼한' : '빠른'} 모델로 다시 물어보기
        </button>
      )}
      {p && (
        <>
          <div className="options">
            {p.options.map((o, n) => (
              <Option key={n} id={i.id} n={n} o={o} proposal={p} />
            ))}
          </div>
          {p.status === 'open' ? (
            <button onClick={() => tryCall(api.rejectProposal(i.id))}>거절</button>
          ) : (
            <p className={p.status === 'expired' ? 'warn' : 'dim'}>
              {STATUS[p.status]}
              {p.by && ` · ${p.by}`}
            </p>
          )}
          {(p.status === 'applied' || p.status === 'half') && (
            <Result id={i.id} p={p} precise={precise} />
          )}
        </>
      )}
    </li>
  )
}

export function Chat({ onSettings }: { onSettings: () => void }) {
  const { items, busy, spent } = useStore((s) => s.chat)
  const ai = useStore((s) => s.shared.ai)
  const [text, setText] = useState('')
  const [careful, setCareful] = useState(false)
  // 한 칸만 정해 두었으면 그 칸을 쓴다
  const precise = ai.fast ? careful && !!ai.precise : !!ai.precise
  const end = useRef<HTMLLIElement>(null)
  useEffect(() => void end.current?.scrollIntoView({ block: 'end' }), [items.length, busy])

  const send = async () => {
    const question = text.trim()
    if (!question || busy) return
    setText('')
    // 받아 주지 않았으면 쓴 글을 돌려준다
    if ((await tryCall(api.ask(question, precise).then(() => true))) !== true) setText(question)
  }
  const ready = ai.fast || ai.precise
  const admin = useStore((s) => s.me?.role === 'admin')
  return (
    <aside className="chat" aria-label="AI 도우미">
      <header>
        <strong>AI 도우미</strong>
        <button disabled={busy || !items.length} onClick={() => tryCall(api.newChat())}>
          새 대화
        </button>
      </header>
      <ul role="log" aria-live="polite">
        {!items.length && (
          <li className="dim">
            어떤 소리가 불편한지 편하게 적어 주세요. 예: “보컬이 잘 안 들려요”. AI는 제안만 하고,
            적용은 직접 누를 때만 됩니다.
          </li>
        )}
        {items.map((i, n) => (
          <Item key={i.id} i={i} last={n === items.length - 1 && !busy} precise={precise} />
        ))}
        {busy && (
          <li className="say ai">
            <p>살펴보는 중…</p>
            <button onClick={() => tryCall(api.stopAi())}>멈추기</button>
          </li>
        )}
        <li ref={end} />
      </ul>
      {ready && !busy && items.at(-1)?.proposal?.status !== 'open' && (
        <details open={!items.length}>
          <summary>빠른 버튼</summary>
          <Quick onPick={(t) => void tryCall(api.ask(t, precise))} />
        </details>
      )}
      {ready ? (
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
            {ai.fast && ai.precise && (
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
            {(precise ? ai.precise : ai.fast)?.model} · 이번 달 ${spent.toFixed(2)} / $
            {ai.monthlyLimit}
          </small>
        </form>
      ) : (
        <div className="form">
          <p>AI를 쓰려면 {admin ? '' : '관리자가 '}API 키와 모델을 먼저 정해야 합니다.</p>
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
