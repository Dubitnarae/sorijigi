import { useState } from 'react'
import {
  SCENE_MAX,
  SCENE_NAME,
  slotId,
  slotNext,
  slotText,
  two,
  type SceneInfo,
} from '../../../packages/shared/mixer.ts'
import { api, runScene, toast, tryCall, useStore } from './store.ts'

const title = (s: SceneInfo) => `${two(s.n)} ${s.name}`.trim()

/** 예배 전에 믹서 씬을 부르고, 지금 상태를 씬으로 저장한다 */
export function Scenes() {
  const admin = useStore((s) => s.me?.role === 'admin')
  const support = useStore((s) => s.me?.support)
  const ready = useStore((s) => s.online && s.status?.phase === 'ready')
  const service = useStore((s) => s.shared.service)
  const viewOnly = useStore((s) => s.shared.viewOnly)
  const slots = useStore((s) => s.shared.slots)
  const [list, setList] = useState<SceneInfo[]>()
  const [picked, pick] = useState<number>()
  const [slotPicked, pickSlot] = useState<string>()
  const [target, setTarget] = useState<number>()
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  // 원격 지원은 보기만 한다
  if (support) return null

  const next = slotNext(slots)
  const slot = slots.find((s) => slotId(s) === slotPicked) ?? next ?? slots[0]
  const find = (n?: number) => list?.find((s) => s.n === n)
  const load = async () => {
    const scenes = await tryCall(api.scenes())
    if (scenes) setList(scenes)
    return scenes
  }
  const work = async (job: () => Promise<unknown>) => {
    setBusy(true)
    await job()
    setBusy(false)
  }
  const recall = (scene?: SceneInfo) =>
    work(async () => {
      // 목록을 본 뒤 믹서에서 이름이 바뀌었을 수 있어 부르기 직전에 서버가 다시 본다
      if (scene && (await runScene({ do: 'load', ...scene })))
        toast(`씬 ${two(scene.n)}번을 불렀습니다. 아래에서 점검하기를 눌러 주세요.`)
    })
  const free = Array.from({ length: SCENE_MAX }, (_, i) => i + 1).filter((n) => !find(n))
  const at = target ?? free[0]
  const usable = ready && !busy && !viewOnly
  // 봉사자는 관리자가 예배에 정해 둔 씬만 부를 수 있다
  const mine = admin ? list : list?.filter((s) => slots.some((x) => x.scene === s.n))
  const chosen = mine?.find((s) => s.n === picked)
  return (
    <section className="card precheck">
      <h3>믹서 씬</h3>
      <p className="dim">
        씬은 믹서에 저장해 둔 전체 상태입니다. 부르면 소리가 한꺼번에 바뀌므로 예배 전에만 씁니다.
      </p>
      {service && <p className="warn">예배 모드에서는 씬을 부를 수 없습니다.</p>}
      {viewOnly && <p className="warn">보기만 하는 상태라 부르거나 저장할 수 없습니다.</p>}
      <div className="banks">
        {next?.scene !== undefined && (
          <button
            className="primary"
            disabled={!usable || service}
            onClick={() =>
              work(async () => {
                const scene = (await load())?.find((s) => s.n === next.scene)
                if (scene) await recall(scene)
                else toast(`씬 ${two(next.scene!)}번을 읽지 못했습니다. 관리자에게 알려 주세요.`)
              })
            }
          >
            「{slotText(next)}」 씬 {two(next.scene)} 부르기
          </button>
        )}
        <button disabled={!ready || busy} onClick={() => work(load)}>
          {busy ? '하는 중…' : list ? '목록 다시 읽기' : '씬 목록 보기'}
        </button>
      </div>
      {mine && !mine.length && (
        <p className="dim">
          {admin
            ? '믹서에 저장된 씬이 없습니다.'
            : '예배에 정해 둔 씬이 없습니다. 관리자가 정해야 부를 수 있습니다.'}
        </p>
      )}
      {mine && mine.length > 0 && (
        <div className="inline">
          <label>
            부를 씬
            <select value={chosen?.n ?? ''} onChange={(e) => pick(Number(e.target.value))}>
              <option value="" disabled>
                고르세요
              </option>
              {mine.map((s) => (
                <option key={s.n} value={s.n}>
                  {title(s)}
                </option>
              ))}
            </select>
          </label>
          <button disabled={!usable || service || !chosen} onClick={() => recall(chosen)}>
            부르기
          </button>
        </div>
      )}
      {admin && list && slot && (
        <div className="inline">
          <label>
            예배마다 부를 씬
            <select value={slotId(slot)} onChange={(e) => pickSlot(e.target.value)}>
              {slots.map((s) => (
                <option key={slotId(s)} value={slotId(s)}>
                  {slotText(s)}
                </option>
              ))}
            </select>
          </label>
          <label>
            씬
            <select
              value={slot.scene ?? ''}
              onChange={(e) =>
                tryCall(
                  api.setSlotScene(
                    slotId(slot),
                    e.target.value === '' ? null : Number(e.target.value),
                  ),
                )
              }
            >
              <option value="">정하지 않음</option>
              {slot.scene !== undefined && !find(slot.scene) && (
                <option value={slot.scene}>{two(slot.scene)} (믹서에 없음)</option>
              )}
              {list.map((s) => (
                <option key={s.n} value={s.n}>
                  {title(s)}
                </option>
              ))}
            </select>
          </label>
        </div>
      )}
      {list && (
        <form
          className="inline"
          onSubmit={(e) => {
            e.preventDefault()
            void work(async () => {
              const old = find(at)?.name
              const clean = name.trim()
              if (!(await runScene({ do: 'save', n: at, name: clean, old }))) return
              toast(`지금 상태를 씬 ${two(at)}번(${clean})에 저장했습니다.`)
              setName('')
              setTarget(undefined)
              await load()
            })
          }}
        >
          <label>
            저장할 칸
            <select value={at ?? ''} onChange={(e) => setTarget(Number(e.target.value))}>
              {free.map((n) => (
                <option key={n} value={n}>
                  {two(n)} (빈 칸)
                </option>
              ))}
              {admin &&
                list
                  .filter((s) => s.n > 0)
                  .map((s) => (
                    <option key={s.n} value={s.n}>
                      {title(s)}에 덮어쓰기
                    </option>
                  ))}
            </select>
          </label>
          <label>
            이름(영문·숫자)
            <input
              value={name}
              maxLength={16}
              placeholder={find(at)?.name ?? '예: SUNDAY 2'}
              onChange={(e) => setName(e.target.value)}
            />
          </label>
          <button disabled={!usable || at === undefined || !SCENE_NAME.test(name.trim())}>
            지금 상태 저장
          </button>
        </form>
      )}
    </section>
  )
}
