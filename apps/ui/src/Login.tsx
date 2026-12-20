import { useState } from 'react'
import { login } from './store.ts'

/** 원격 기기가 처음 들어올 때 */
export function Login() {
  const [name, setName] = useState(localStorage.getItem('name') ?? '')
  const [pin, setPin] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  return (
    <form
      className="card connect"
      onSubmit={async (e) => {
        e.preventDefault()
        setBusy(true)
        setError((await login(name.trim(), pin)) ?? '')
        setPin('')
        setBusy(false)
      }}
    >
      <h3>소리지기 접속</h3>
      <label>
        이름(기록에 남습니다)
        <input
          value={name}
          maxLength={20}
          required
          placeholder="예: 앞자리 태블릿"
          onChange={(e) => setName(e.target.value)}
        />
      </label>
      <label>
        PIN
        <input
          type="password"
          inputMode="numeric"
          autoComplete="off"
          value={pin}
          maxLength={12}
          required
          onChange={(e) => setPin(e.target.value)}
        />
      </label>
      {error && (
        <p className="warn" role="alert">
          {error}
        </p>
      )}
      <button className="primary" disabled={busy}>
        들어가기
      </button>
    </form>
  )
}
