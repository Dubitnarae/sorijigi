import { useEffect, useState } from 'react'
import { encode } from 'uqr'
import { ROLES, type Role } from '../../../packages/shared/mixer.ts'
import { api, ask, toast, tryCall, useStore } from './store.ts'

export function Qr({ text }: { text: string }) {
  const { data, size } = encode(text, { border: 2 })
  const path = data
    .flatMap((row, y) => row.map((on, x) => (on ? `M${x} ${y}h1v1h-1z` : '')))
    .join('')
  return (
    <svg className="qr" viewBox={`0 0 ${size} ${size}`} role="img" aria-label={`${text} QR 코드`}>
      <path d={path} />
    </svg>
  )
}

const CAN: Record<Role, string> = {
  admin: '모든 조작과 설정. 숫자 6자리 이상',
  volunteer: '한도 안의 조작, 제안 적용, 되돌리기. 숫자 4자리 이상',
  reporter: '보기와 신고만. 숫자 4자리 이상',
}

function Pin({ role }: { role: Role }) {
  const saved = useStore((s) => s.remote?.pins.includes(role))
  const [pin, setPin] = useState('')
  const save = async (value: string) => {
    if ((await tryCall(api.savePin(role, value).then(() => true))) !== true) return
    setPin('')
    toast(value ? `${ROLES[role]} PIN을 저장했습니다.` : `${ROLES[role]} 접속을 막았습니다.`)
  }
  return (
    <form
      className="inline"
      onSubmit={(e) => {
        e.preventDefault()
        void save(pin)
      }}
    >
      <label>
        {ROLES[role]} PIN{saved && ' (정해 둠)'}
        <input
          type="password"
          inputMode="numeric"
          autoComplete="off"
          value={pin}
          maxLength={12}
          onChange={(e) => setPin(e.target.value)}
        />
        <small className="dim">{CAN[role]}</small>
      </label>
      <button disabled={!pin}>저장</button>
      {saved && (
        <button type="button" onClick={() => save('')}>
          지우기
        </button>
      )}
    </form>
  )
}

export function Remote() {
  const remote = useStore((s) => s.remote)
  const local = useStore((s) => s.me?.local)
  const [picked, setPicked] = useState(0)
  const [busy, setBusy] = useState(false)
  // 공유기가 PC 주소를 바꿨을 수 있어, QR 을 보여 줄 때마다 다시 묻는다
  useEffect(() => void api.tellRemote().catch(() => {}), [])
  if (!remote) return null
  const url = remote.urls[picked] ?? remote.urls[0]
  return (
    <section className="card remote">
      <h3>원격 모드(태블릿·휴대폰)</h3>
      {local ? (
        <>
          <p className="dim">
            같은 공유기에 연결된 태블릿과 휴대폰에서 이 화면을 엽니다. 켜기 전에 쓸 역할의 PIN을
            정해 주세요. 믹서는 지금처럼 이 PC만 다룹니다.
          </p>
          {(Object.keys(ROLES) as Role[]).map((r) => (
            <Pin key={r} role={r} />
          ))}
          <button
            className={remote.on ? '' : 'primary'}
            disabled={busy}
            onClick={async () => {
              if (remote.on && !(await ask('원격 모드를 끄면 접속한 기기가 모두 끊깁니다.'))) return
              setBusy(true)
              await tryCall(api.setRemote(!remote.on))
              setBusy(false)
            }}
          >
            {remote.on ? '원격 모드 끄기' : '원격 모드 켜기'}
          </button>
        </>
      ) : (
        <p className="dim">PIN과 켜기·끄기는 방송실 PC에서만 바꿀 수 있습니다.</p>
      )}
      {remote.error && <p className="warn">{remote.error}</p>}
      {remote.on && !url && (
        <p className="warn">이 PC가 공유기에 연결되어 있지 않아 접속 주소가 없습니다.</p>
      )}
      {remote.on && url && (
        <>
          <p>태블릿 카메라로 QR 코드를 비추거나 주소를 직접 입력하세요.</p>
          <Qr text={url} />
          <p className="url">{url}</p>
          {remote.urls.length > 1 && (
            <div className="banks">
              <span className="dim">안 열리면 다른 주소:</span>
              {remote.urls.map((u, i) => (
                <button key={u} aria-pressed={u === url} onClick={() => setPicked(i)}>
                  {new URL(u).hostname}
                </button>
              ))}
            </div>
          )}
          <p className="dim">
            처음 켤 때 Windows 방화벽 창이 뜨면 <strong>개인 네트워크</strong>만 체크하고 허용해
            주세요. 손님용 Wi-Fi에서는 열리지 않을 수 있습니다.
          </p>
        </>
      )}
      {remote.devices.length > 0 && <h3>접속한 기기</h3>}
      <ul className="list">
        {remote.devices.map((d) => (
          <li key={d.id}>
            <span>
              {d.name} · {ROLES[d.role]}{' '}
              <small className="dim">
                {d.ip} ·{' '}
                {d.online
                  ? '접속 중'
                  : `화면 닫음, 마지막 ${new Date(d.seen).toLocaleString('ko-KR', { dateStyle: 'short', timeStyle: 'short' })}`}
              </small>
            </span>
            <button onClick={() => tryCall(api.kick(d.id))}>끊기</button>
          </li>
        ))}
      </ul>
    </section>
  )
}
