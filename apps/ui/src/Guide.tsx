import { useEffect, useRef, useState } from 'react'
import { LEADER, TROUBLES } from '../../../packages/shared/learn.ts'

/** 문제 해결 안내: 한 번에 한 단계씩. 보면서 페이더를 만져야 하므로 화면을 덮는 창으로 띄우지 않는다 */
export function Guide({ id, onClose }: { id: string; onClose: () => void }) {
  const { title, start, nodes } = TROUBLES.find((t) => t.id === id)!
  /** 지나온 단계. 끝나면 마지막이 solved 나 call-leader 다 */
  const [path, setPath] = useState([start])
  const now = path.at(-1)!
  const node = nodes[now]
  const top = useRef<HTMLElement>(null)
  useEffect(() => top.current?.focus(), [])
  return (
    <section ref={top} tabIndex={-1} className="option guide" aria-label={title}>
      <h4>{title}</h4>
      <div role="status">
        <p className="dim">
          {node ? `${path.length}단계 · ${node.ask ? '확인해 주세요' : '이렇게 해 보세요'}` : '끝'}
        </p>
        <p>{node ? (node.ask ?? node.do) : now === 'solved' ? '해결됐습니다.' : LEADER}</p>
      </div>
      {node?.options.map((o) => (
        <button
          key={o.label}
          className={o.end === 'solved' ? 'primary' : ''}
          onClick={() => setPath([...path, (o.next ?? o.end)!])}
        >
          {o.label}
        </button>
      ))}
      <div className="banks">
        {path.length > 1 && (
          <button onClick={() => setPath(path.slice(0, -1))}>한 단계 뒤로</button>
        )}
        <span className="push" />
        <button onClick={onClose}>닫기</button>
      </div>
    </section>
  )
}
