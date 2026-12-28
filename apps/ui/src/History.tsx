import { useEffect, useRef, useState } from 'react'
import { label, moveText, named, valueText } from '../../../packages/shared/labels.ts'
import {
  SCOPES,
  type ChangeResult,
  type DiffItem,
  type Preset,
  type Scope,
  type Snapshot,
  type Value,
} from '../../../packages/shared/mixer.ts'
import { HandoverCard } from './Service.tsx'
import { api, ask, toast, tryCall, undo, undoAsked, useStore } from './store.ts'

const when = (at: number) =>
  new Date(at).toLocaleString('ko-KR', { dateStyle: 'short', timeStyle: 'medium' })
const SOURCE = { manual: '직접 조작', proposal: 'AI 제안', restore: '되돌리기·복원' }

export function Change({ address, from, to }: { address: string; from: Value; to: Value }) {
  const name = useStore((s) => label(named(s.values, s.shared.strips), address))
  const move = moveText(address, from, to)
  return (
    <div>
      {name}: {valueText(address, from)} → <b>{valueText(address, to)}</b>
      {move && <small> ({move})</small>}
    </div>
  )
}

type Diff = {
  title: string
  items: DiffItem[]
  load: () => Promise<DiffItem[]>
  run: (seen: DiffItem[]) => Promise<ChangeResult>
}
/** 무엇이 바뀌는지 보여 주고 승인받는다 */
function Preview({ diff, onClose }: { diff: Diff; onClose: (next?: Diff) => void }) {
  const [busy, setBusy] = useState(false)
  // 긴 목록 아래쪽에서 눌러도 보이게 한다
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => void box.current?.scrollIntoView({ block: 'nearest' }), [diff])
  const usable = diff.items.filter((i) => !i.blocked).length
  return (
    <div ref={box} className="preview">
      <h4>{diff.title}</h4>
      {diff.items.length === 0 && <p>지금과 같습니다. 바뀌는 것이 없습니다.</p>}
      <div className="scroll">
        {diff.items.map((i) => (
          <div key={i.address} className={i.blocked ? 'dim' : ''}>
            <Change address={i.address} from={i.from} to={i.to} />
            {i.blocked && <small>제외: {i.blocked}</small>}
          </div>
        ))}
      </div>
      <button
        className="primary"
        disabled={!usable || busy}
        onClick={async () => {
          setBusy(true)
          const r = await tryCall(diff.run(diff.items))
          // 거절되면 그사이 달라졌을 수 있으므로 지금 목록으로 바꿔 보여 준다
          const items = r?.ok === false ? await tryCall(diff.load()) : undefined
          setBusy(false)
          if (r) toast(r.ok ? (r.note ?? '바꿨습니다.') : r.text)
          if (r?.ok) onClose()
          else if (items) onClose({ ...diff, items })
        }}
      >
        {busy ? '바꾸는 중…' : `${usable}개 항목 바꾸기`}
      </button>
      <button onClick={() => onClose()}>취소</button>
    </div>
  )
}

function Presets() {
  const admin = useStore((s) => s.me?.role === 'admin')
  const service = useStore((s) => s.shared.service)
  const [list, setList] = useState<Preset[]>([])
  const [name, setName] = useState('')
  const [scope, setScope] = useState<Scope>('all')
  const [diff, setDiff] = useState<Diff | null>(null)
  const load = async () => setList((await tryCall(api.presets())) ?? [])
  useEffect(() => void load(), [])
  return (
    <section className="card">
      <h3>예배별 프리셋</h3>
      {admin && (
        <form
          className="inline"
          onSubmit={async (e) => {
            e.preventDefault()
            const same = list.some((p) => p.name === name.trim())
            if (same && !(await ask(`“${name.trim()}” 프리셋을 지금 상태로 덮어씁니다.`))) return
            if ((await tryCall(api.savePreset(name, scope).then(() => true))) !== true) return
            setName('')
            void load()
          }}
        >
          <label>
            이름
            <input
              value={name}
              maxLength={60}
              onChange={(e) => setName(e.target.value)}
              placeholder="예: 주일 2부"
            />
          </label>
          <label>
            범위
            <select value={scope} onChange={(e) => setScope(e.target.value as Scope)}>
              {Object.entries(SCOPES).map(([k, text]) => (
                <option key={k} value={k}>
                  {text}
                </option>
              ))}
            </select>
          </label>
          <button disabled={!name.trim()}>지금 상태로 저장</button>
        </form>
      )}
      {service && <p className="warn">예배 모드에서는 프리셋을 불러올 수 없습니다.</p>}
      {diff && <Preview diff={diff} onClose={(next) => setDiff(next ?? null)} />}
      {!list.length && <p className="dim">저장한 프리셋이 없습니다.</p>}
      <ul className="list">
        {list.map((p) => (
          <li key={p.id}>
            <span>
              {p.name}{' '}
              <small className="dim">
                {SCOPES[p.scope]} · {when(p.at)}
              </small>
            </span>
            <span className="banks">
              <button
                disabled={service}
                onClick={async () => {
                  const load = () => api.presetDiff(p.id)
                  const items = await tryCall(load())
                  if (items)
                    setDiff({
                      title: `“${p.name}” 프리셋을 불러오면`,
                      items,
                      load,
                      run: (seen) => api.loadPreset(p.id, seen),
                    })
                }}
              >
                불러오기
              </button>
              {admin && (
                <button
                  onClick={async () => {
                    if (!(await ask(`“${p.name}” 프리셋을 지웁니다. 되돌릴 수 없습니다.`))) return
                    await tryCall(api.deletePreset(p.id))
                    setDiff(null)
                    void load()
                  }}
                >
                  지우기
                </button>
              )}
            </span>
          </li>
        ))}
      </ul>
    </section>
  )
}

function Snapshots() {
  const [list, setList] = useState<Snapshot[]>([])
  const [name, setName] = useState('')
  const [diff, setDiff] = useState<Diff | null>(null)
  const load = async () => setList((await tryCall(api.snapshots())) ?? [])
  useEffect(() => void load(), [])

  return (
    <section className="card">
      <h3>저장한 상태(스냅샷)</h3>
      <form
        className="inline"
        onSubmit={async (e) => {
          e.preventDefault()
          await tryCall(api.takeSnapshot(name))
          setName('')
          void load()
        }}
      >
        <label>
          이름
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="예: 성탄 리허설"
          />
        </label>
        <button>지금 상태 저장</button>
      </form>
      {diff && <Preview diff={diff} onClose={(next) => setDiff(next ?? null)} />}
      <ul className="list">
        {list.map((s) => (
          <li key={s.id}>
            <span>
              {s.reason} <small className="dim">{when(s.at)}</small>
            </span>
            <button
              onClick={async () => {
                const load = () => api.diff(s.id)
                const items = await tryCall(load())
                if (items)
                  setDiff({
                    title: `“${s.reason}”(${when(s.at)})으로 돌리면`,
                    items,
                    load,
                    run: (seen) => api.restore(s.id, seen),
                  })
              }}
            >
              차이 보기
            </button>
          </li>
        ))}
      </ul>
    </section>
  )
}

export function History() {
  const log = useStore((s) => s.log)
  const support = useStore((s) => s.me?.support)
  return (
    <div className="page two">
      <section className="card">
        <h3>변경 이력</h3>
        {log.length === 0 && <p className="dim">아직 바꾼 것이 없습니다.</p>}
        <ul className="list">
          {log.map((e) => (
            <li key={e.id} className={e.undone ? 'dim' : ''}>
              <div>
                <small className="dim">
                  {when(e.at)} · {e.who} · {e.reason || SOURCE[e.source]}
                </small>
                {e.items.slice(0, 8).map((i) => (
                  <Change key={i.address} address={i.address} from={i.before} to={i.after} />
                ))}
                {e.items.length > 8 && <div>… 외 {e.items.length - 8}개</div>}
                {e.result === 'failed' && <div className="warn">믹서에서 확인되지 않음</div>}
              </div>
              {e.undone ? (
                <small>되돌림</small>
              ) : (
                !support &&
                e.items.length > 0 && (
                  <button onClick={() => (e.items.length > 1 ? undoAsked(e) : undo(e.id))}>
                    되돌리기
                  </button>
                )
              )}
            </li>
          ))}
        </ul>
      </section>
      {!support && (
        <div>
          <HandoverCard />
          <Presets />
          <Snapshots />
        </div>
      )}
    </div>
  )
}
