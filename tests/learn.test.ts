import { expect, test } from 'vitest'
import { GUIDES, TROUBLES } from '../packages/shared/learn.ts'
import content from '../packages/shared/sorigil.json' with { type: 'json' }
import { build, hasSorigil } from '../tools/get-sorigil.ts'

test.skipIf(!hasSorigil)('소리길에서 고친 글이 빠짐없이 들어 있다(다르면 npm run sorigil)', () => {
  expect(content).toEqual(build())
})

test('안내는 어느 버튼을 눌러도 다음 단계나 끝으로 이어진다', () => {
  for (const { id, start, nodes } of TROUBLES) {
    expect(nodes[start], id).toBeDefined()
    // 화면은 지나온 길에 단계와 끝을 함께 적는다
    for (const end of ['solved', 'call-leader']) expect(nodes[end]).toBeUndefined()
    for (const o of Object.values(nodes).flatMap((n) => n.options))
      expect(o.end ?? nodes[o.next!], `${id}: ${o.label}`).toBeDefined()
  }
  for (const id of Object.values(GUIDES)) expect(TROUBLES.map((t) => t.id)).toContain(id)
})
