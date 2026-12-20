// X32 씬 파일(.scn) 읽기. 한 줄이 /node 답과 같은 글자라 같은 해석을 쓴다. 데모 모드의 가상 믹서에만 넣는다.
import type { Value } from '../../../../packages/shared/mixer.ts'
import { NODES, normalize, parseNode } from './params.ts'

const SCENE_MAX = 1 << 20

/** missing 은 파일에 없거나 읽지 못한 줄 수 */
export function readScene(text: unknown): { values: [string, Value][]; missing: number } {
  const lines = typeof text === 'string' && text.length <= SCENE_MAX ? text.split(/\r?\n/) : []
  const read = new Map(
    lines.flatMap((line) => {
      const r = line.startsWith('/') ? parseNode(line) : undefined
      const ok = r?.values.every(([a, v]) => normalize(a, v) !== undefined)
      return r && ok ? [[r.node, r.values] as const] : []
    }),
  )
  // 채널 프리셋(.chn) 같은 다른 파일을 막는다
  if (!read.has('ch/01/config') || !read.has('main/st/mix'))
    throw new Error('X32 씬 파일(.scn)이 아닙니다.')
  return { values: [...read.values()].flat(), missing: NODES.length - read.size }
}
