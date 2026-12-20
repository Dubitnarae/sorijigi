// 예배 후 요약: 그동안의 변경 이력을 다음 봉사자가 읽을 글로 모은다. AI 없이도 만들어진다.
import { label, valueText } from '../../../../packages/shared/labels.ts'
import type { LogEntry, Value, Values } from '../../../../packages/shared/mixer.ts'
import { looksSame } from '../engine/engine.ts'

const LINES = 20
const clock = (at: number) =>
  new Date(at).toLocaleString('ko-KR', {
    month: 'long',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  })

/** entries 는 오래된 것부터. titles 를 끄면 사람이나 채널 이름이 들어 있을 수 있는 제안 제목을 뺀다 */
export function summarize(
  entries: LogEntry[],
  values: Values,
  from: number,
  to: number,
  titles = true,
): string {
  const net = new Map<string, { before: Value; after: Value }>()
  for (const i of entries.filter((e) => e.result === 'ok').flatMap((e) => e.items))
    net.set(i.address, { before: net.get(i.address)?.before ?? i.before, after: i.after })
  const left = [...net].filter(([address, v]) => !looksSame(address, v.before, v.after))
  const undone = entries.filter((e) => e.undone).length
  const failed = entries.filter((e) => e.result === 'failed').length
  const proposals = entries.filter((e) => e.source === 'proposal' && !e.undone && e.result === 'ok')
  const some = (lines: string[]) => [
    ...lines.slice(0, LINES).map((l) => `- ${l}`),
    ...(lines.length > LINES ? [`- 그 밖에 ${lines.length - LINES}개`] : []),
  ]
  return [
    `${clock(from)} – ${clock(to)}`,
    entries.length
      ? `바꾼 횟수 ${entries.length}번${undone ? `, 그중 되돌린 것 ${undone}번` : ''}`
      : '이 프로그램으로 바꾼 것이 없습니다.',
    ...(failed ? [`믹서에서 확인되지 않은 변경 ${failed}번: 믹서 화면을 확인해 주세요.`] : []),
    ...(left.length
      ? [
          '시작할 때와 달라진 것:',
          ...some(
            left.map(
              ([a, v]) =>
                `${label(values, a)}: ${valueText(a, v.before)} → ${valueText(a, v.after)}`,
            ),
          ),
        ]
      : entries.length
        ? ['끝났을 때는 모두 처음 값으로 돌아와 있습니다.']
        : []),
    ...(titles && proposals.length
      ? ['적용한 제안:', ...some(proposals.map((e) => e.reason))]
      : []),
  ].join('\n')
}
