import { useEffect, useState } from 'react'
import { label, valueText } from '../../../packages/shared/labels.ts'
import type { DiffItem, Snapshot, Value } from '../../../packages/shared/mixer.ts'
import { api, toast, tryCall, undo, useStore } from './store.ts'

const when = (at: number) =>
  new Date(at).toLocaleString('ko-KR', { dateStyle: 'short', timeStyle: 'medium' })
const SOURCE = { manual: '직접 조작', proposal: 'AI 제안', restore: '되돌리기·복원' }

export function Change({ address, from, to }: { address: string; from: Value; to: Value }) {
  const name = useStore((s) => label(s.values, address))
  return (
    <div>
      {name}: {valueText(address, from)} → <b>{valueText(address, to)}</b>
    </div>
  )
}

function Snapshots() {
  const [list, setList] = useState<Snapshot[]>([])
  const [name, setName] = useState('')
  const [preview, setPreview] = useState<{ snap: Snapshot; items: DiffItem[] } | null>(null)
  const [busy, setBusy] = useState(false)
  const load = async () => setList((await tryCall(api.snapshots())) ?? [])
  useEffect(() => void load(), [])
  const usable = preview?.items.filter((i) => !i.blocked).length ?? 0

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
      {preview && (
        <div className="preview">
          <h4>
            “{preview.snap.reason}”({when(preview.snap.at)})으로 돌리면
          </h4>
          {preview.items.length === 0 && <p>지금과 같습니다. 바뀌는 것이 없습니다.</p>}
          <div className="scroll">
            {preview.items.map((i) => (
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
              const r = await tryCall(api.restore(preview.snap.id))
              setBusy(false)
              if (r) toast(r.ok ? '복원했습니다.' : r.text)
              if (r?.ok) setPreview(null)
            }}
          >
            {busy ? '복원하는 중…' : `${usable}개 항목 복원`}
          </button>
          <button onClick={() => setPreview(null)}>취소</button>
        </div>
      )}
      <ul className="list">
        {list.map((s) => (
          <li key={s.id}>
            <span>
              {s.reason} <small className="dim">{when(s.at)}</small>
            </span>
            <button
              onClick={async () => {
                const items = await tryCall(api.diff(s.id))
                if (items) setPreview({ snap: s, items })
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
                <button onClick={() => undo(e.id)}>되돌리기</button>
              )}
            </li>
          ))}
        </ul>
      </section>
      <Snapshots />
    </div>
  )
}
