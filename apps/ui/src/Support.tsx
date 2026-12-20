import { useState } from 'react'
import { Qr } from './Remote.tsx'
import { api, ask, toast, tryCall, useStore } from './store.ts'

const stop = async () => {
  if (await ask('원격 지원을 끝냅니다. 보낸 링크는 더 쓸 수 없습니다.'))
    await tryCall(api.stopSupport())
}

/** 지원 중에는 모든 교회 화면에 늘 보인다 */
export function SupportBar() {
  const on = useStore((s) => s.shared.support)
  const me = useStore((s) => s.me)
  if (!on || !me || me.support) return null
  return (
    <div className="alerts" role="status">
      <span>원격 지원 중 — 개발자가 인터넷으로 이 화면을 볼 수 있습니다</span>
      {me.role !== 'reporter' && <button onClick={stop}>끝내기</button>}
    </div>
  )
}

/** 교회에서 개발자를 부를 때 */
export function Support() {
  const local = useStore((s) => s.me?.local)
  const support = useStore((s) => s.support)
  const [problem, setProblem] = useState('')
  const [names, setNames] = useState(false)
  if (!local) return null
  return (
    <section className="card remote">
      <h3>원격 지원</h3>
      {!support && (
        <form
          onSubmit={async (e) => {
            e.preventDefault()
            if ((await tryCall(api.startSupport(problem, names).then(() => true))) === true)
              setProblem('')
          }}
        >
          <p className="dim">
            개발자에게 이 화면을 인터넷으로 보여 줍니다. 개발자는 보기와 제안만 할 수 있고, 믹서는
            여기서 <strong>적용</strong>을 눌러야 바뀝니다. 1시간이 지나면 저절로 끝납니다.
          </p>
          <label>
            어떤 문제인가요?
            <input
              value={problem}
              maxLength={300}
              required
              placeholder="예: 방송에 설교 소리가 안 나가요"
              onChange={(e) => setProblem(e.target.value)}
            />
          </label>
          <p>
            <label>
              <input type="checkbox" checked={names} onChange={(e) => setNames(e.target.checked)} />{' '}
              채널 이름과 사람 이름도 보내기
            </label>
          </p>
          <p className="dim">
            믹서 값, 레벨, 대화, 문제 기록이 Cloudflare를 거쳐 개발자에게 가고, 개발자가 함께 쓰는
            AI(Claude)도 읽습니다. 소리, API 키, PIN은 보내지 않습니다. 직접 적은 글 속의 이름은 다
            가려지지 않을 수 있습니다.
          </p>
          <button className="primary" disabled={!problem.trim()}>
            원격 지원 요청
          </button>
        </form>
      )}
      {support?.stage === 'starting' && <p role="status">링크를 만드는 중입니다(최대 45초).</p>}
      {support?.stage === 'retrying' && (
        <p role="status">연결이 잘 안 되어 다시 시도하는 중입니다. 그대로 기다려 주세요.</p>
      )}
      {support?.stage === 'on' && (
        <>
          <p>
            아래 링크를 <strong>개발자에게만</strong> 보내 주세요. 링크가 있으면 누구나 볼 수
            있습니다.
          </p>
          <button
            className="primary"
            onClick={async () => {
              const ok = await tryCall(navigator.clipboard.writeText(support.url).then(() => true))
              if (ok) toast('링크를 복사했습니다. 카카오톡에 붙여 넣어 보내 주세요.')
            }}
          >
            링크 복사
          </button>
          <p className="dim">이 PC에 카카오톡이 없으면 휴대폰으로 QR 코드를 찍어 공유하세요.</p>
          <Qr text={support.url} />
          <p role="status">
            {support.watching
              ? `개발자 화면 ${support.watching}개가 보고 있습니다`
              : '아직 들어온 화면이 없습니다'}{' '}
            ·{' '}
            {new Date(support.until).toLocaleTimeString('ko', {
              hour: '2-digit',
              minute: '2-digit',
            })}
            까지
          </p>
        </>
      )}
      {support && <button onClick={stop}>끝내기</button>}
    </section>
  )
}

/** 지원하는 쪽에서 교회 화면으로 글을 보낸다 */
export function SupportSay() {
  const [text, setText] = useState('')
  return (
    <form
      onSubmit={async (e) => {
        e.preventDefault()
        if ((await tryCall(api.say(text).then(() => true))) === true) setText('')
      }}
    >
      <textarea
        value={text}
        rows={2}
        maxLength={1000}
        aria-label="교회에 보낼 글"
        placeholder="교회 화면에 보일 글"
        onChange={(e) => setText(e.target.value)}
      />
      <button className="primary" disabled={!text.trim()}>
        보내기
      </button>
    </form>
  )
}
