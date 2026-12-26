import { useState } from 'react'
import { CHECK_ITEMS, CHECKLIST } from '../../../packages/shared/learn.ts'
import {
  NOTE_MAX,
  slotId,
  slotNext,
  slotText,
  type Notes,
  type Precheck as Result,
} from '../../../packages/shared/mixer.ts'
import { api, ask, toast, tryCall, useStore } from './store.ts'

const when = (at: number) =>
  new Date(at).toLocaleString('ko-KR', { dateStyle: 'short', timeStyle: 'short' })

/** 지난번 사람이 남긴 말. 점검 탭을 열면 맨 먼저 보인다 */
export function LastNext() {
  const last = useStore((s) => s.shared.lastNext)
  // 이름을 뺀 원격 지원에는 글이 비어서 온다
  if (!last?.next) return null
  const day = new Date(`${last.day}T00:00`).toLocaleDateString('ko-KR', {
    month: 'long',
    day: 'numeric',
    weekday: 'long',
  })
  return (
    <section className="card">
      <h3>지난번에 남긴 말</h3>
      <p className="handover">{last.next}</p>
      <small className="dim">{day}에 적음 · 새로 남기면 바뀝니다</small>
    </section>
  )
}

/** 무엇과 견줬는지. 그 예배의 기준이 없어 공통 기준을 썼으면 그렇게 알린다 */
const against = ({ slot, own, baseAt }: Result) =>
  own
    ? `${when(baseAt!)}에 저장한 「${slot}」 기준`
    : slot
      ? `「${slot}」 기준이 따로 없어 ${when(baseAt!)}에 저장한 공통 기준`
      : `${when(baseAt!)}에 저장한 기준`

type Checked = Result & { at: number }
/** 마지막 점검. 고치러 믹서 탭에 다녀와도 남도록 화면 밖에 둔다 */
let kept: Checked | undefined
/** 지난 날의 결과는 보이지 않는다 */
const today = () =>
  kept && new Date(kept.at).toDateString() === new Date().toDateString() ? kept : undefined

export function Precheck() {
  const admin = useStore((s) => s.me?.role === 'admin')
  const ready = useStore((s) => s.online && s.status?.phase === 'ready')
  const [result, show] = useState(today)
  /** 다른 탭에 다녀왔으면 그사이 고쳤을 수 있다 */
  const [old, setOld] = useState(!!result)
  const setResult = (r?: Checked) => {
    kept = r
    show(r)
    setOld(false)
  }
  const slots = useStore((s) => s.shared.slots)
  /** 고르지 않으면 지금이나 다음 예배. 1부가 끝나면 저절로 2부로 바뀐다 */
  const next = useStore((s) => {
    const slot = slotNext(s.shared.slots)
    return slot ? slotId(slot) : ''
  })
  const [picked, pick] = useState<string>()
  const slot = slots.find((s) => slotId(s) === (picked ?? next))
  const base = slot ? `「${slotText(slot)}」 기준` : slots.length ? '공통 기준' : '기준'
  const [busy, setBusy] = useState(false)
  const run = async () => {
    setBusy(true)
    const r = await tryCall(api.precheck(slot ? slotId(slot) : ''))
    setBusy(false)
    // 실패하면 앞의 결과를 지금 것으로 잘못 보지 않게 지운다
    setResult(r && { ...r, at: Date.now() })
  }
  const bad = result?.findings.filter((f) => f.bad) ?? []
  const notes = result?.findings.filter((f) => !f.bad) ?? []
  return (
    <section className="card precheck">
      <h3>예배 전 점검</h3>
      <p className="dim">
        씬을 부른 뒤 누르면 꺼져 있거나 달라진 것을 찾아 줍니다. 믹서는 바꾸지 않습니다.
      </p>
      {slots.length > 0 && (
        <p>
          <label>
            어느 예배{' '}
            <select value={slot ? slotId(slot) : ''} onChange={(e) => pick(e.target.value)}>
              {slots.map((s, n) => (
                <option key={n} value={slotId(s)}>
                  {slotText(s)}
                </option>
              ))}
              <option value="">공통</option>
            </select>
          </label>
        </p>
      )}
      <div className="banks">
        <button className="primary" disabled={!ready || busy} onClick={run}>
          {busy ? '점검하는 중…' : result ? '다시 점검' : '점검하기'}
        </button>
        {admin && (
          <button
            disabled={!ready}
            onClick={async () => {
              const yes = await ask(
                `지금 게인, 페이더, 뮤트, 보내는 양을 ${base}으로 저장합니다. 소리가 잘 맞을 때 누르세요. 전에 저장한 ${base}은 지워집니다.${slots.length ? ' 나머지 기준은 그대로입니다.' : ''}`,
              )
              if (
                !yes ||
                (await tryCall(api.saveBase(slot ? slotId(slot) : '').then(() => true))) !== true
              )
                return
              toast(`지금 상태를 ${base}으로 저장했습니다.`)
              if (result) void run()
            }}
          >
            지금 상태를 기준으로 저장
          </button>
        )}
      </div>
      {result && (
        <div role="status">
          {old && (
            <p className="warn">
              {when(result.at)}에 점검한 결과입니다. 그 뒤에 고친 것이 있으면 다시 점검을 누르세요.
            </p>
          )}
          <p>
            마지막으로 부른 씬: <b>{result.scene || '읽지 못했습니다. 믹서 화면에서 봐 주세요.'}</b>{' '}
            <small className="dim">{when(result.at)} 점검</small>
          </p>
          {bad.length ? (
            <ul>
              {bad.map((f) => (
                <li key={f.text} className="check high">
                  {f.text}
                </li>
              ))}
            </ul>
          ) : (
            <p className="check ok">꺼져 있거나 달라진 것이 없습니다.</p>
          )}
          {notes.length > 0 && (
            <>
              <p className="dim">안 쓰는 것이면 그대로 두세요.</p>
              <ul className="dim">
                {notes.map((f) => (
                  <li key={f.text}>{f.text}</li>
                ))}
              </ul>
            </>
          )}
          <p className="dim">
            {result.baseAt
              ? `${against(result)}과 견줬습니다.${result.gainsOnly ? ' 전에 저장한 기준이라 게인만 봤습니다. 소리가 잘 맞을 때 관리자가 다시 저장하면 페이더·뮤트·보내는 양도 견줍니다.' : ''}`
              : '기준이 없어 달라진 것은 견주지 않았습니다. 소리가 잘 맞을 때 관리자가 기준을 저장해 주세요.'}
          </p>
        </div>
      )}
    </section>
  )
}

/** 믹서로는 알 수 없어 사람이 직접 보는 것. 어느 기기에서 체크해도 모두에게 보인다 */
export function Checklist() {
  const checks = useStore((s) => s.shared.checks)
  const support = useStore((s) => s.me?.support)
  const online = useStore((s) => s.online)
  const done = CHECK_ITEMS.filter((i) => checks[i.id]).length
  const must = CHECK_ITEMS.filter((i) => i.critical && !checks[i.id]).length
  return (
    <section className="card checklist">
      <h3>준비 체크리스트 · {CHECKLIST.title}</h3>
      <p className="dim">
        직접 봐야 하는 것입니다. 휴대폰·태블릿에서 체크해도 여기에 모이고, 날이 바뀌면 비워집니다.
      </p>
      <p role="status" className={must ? 'warn' : done === CHECK_ITEMS.length ? 'check ok' : ''}>
        {done}/{CHECK_ITEMS.length} 했습니다{must > 0 && ` · 필수 ${must}개 남음`}
      </p>
      {CHECKLIST.sections.map((s) => (
        <fieldset key={s.title}>
          <legend>{s.title}</legend>
          {s.items.map((i) => {
            const by = checks[i.id]
            return (
              <label key={i.id}>
                <input
                  type="checkbox"
                  checked={!!by}
                  disabled={!online || support}
                  onChange={(e) => tryCall(api.check(i.id, e.target.checked))}
                />
                <span>
                  {i.critical && <b className="warn">필수 </b>}
                  {i.text}
                  {i.detail && <small className="dim">{i.detail}</small>}
                  {by && (
                    <small className="check ok">
                      {by.who} ·{' '}
                      {new Date(by.at).toLocaleTimeString('ko-KR', { timeStyle: 'short' })}
                    </small>
                  )}
                </span>
              </label>
            )
          })}
        </fieldset>
      ))}
      <Note kind="note" label="특이사항" example="예: 무선 2번이 가끔 끊겼습니다." />
      <Note kind="next" label="다음 사람에게" example="예: 건전지가 두 개 남았습니다." />
      <p className="dim">
        이음길을 함께 쓰면 체크 결과와 적은 글이 예배 요약에 들어갑니다. 날이 바뀌면 칸은 비워지고,
        「다음 사람에게」는 이 화면 맨 위에 보입니다.
      </p>
    </section>
  )
}

/** 저장하지 않은 글. 다른 탭을 보고 와도 남는다 */
const drafts: Partial<Notes> = {}

// shortcut: 두 기기에서 같은 칸을 함께 고치면 나중에 저장한 글만 남음. 그런 일이 생기면 고치기 전 글을 함께 보내 견준다
function Note({ kind, label, example }: { kind: keyof Notes; label: string; example: string }) {
  const saved = useStore((s) => s.shared.notes[kind])
  const support = useStore((s) => s.me?.support)
  const online = useStore((s) => s.online)
  const [draft, show] = useState(drafts[kind])
  const setDraft = (text?: string) => {
    drafts[kind] = text
    show(text)
  }
  const save = async () => {
    const text = drafts[kind]
    if (text === undefined) return
    if (text.trim() !== saved) {
      if ((await tryCall(api.saveNote(kind, text).then(() => true))) !== true) return
      toast('저장했습니다.')
    }
    // 저장하는 사이에 더 적었으면 그대로 둔다
    if (drafts[kind] === text) setDraft()
  }
  return (
    <div className="church-note">
      <label htmlFor={`note-${kind}`}>{label}</label>
      <textarea
        id={`note-${kind}`}
        rows={2}
        maxLength={NOTE_MAX}
        placeholder={example}
        value={draft ?? saved}
        disabled={support}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={save}
      />
      {draft !== undefined && (
        <button className="primary" disabled={!online} onClick={save}>
          {label} 저장
        </button>
      )}
    </div>
  )
}
