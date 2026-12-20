import { expect, test } from 'vitest'
import { decode, encode } from '../apps/desktop/src/mixer/osc.ts'

test('글자·정수·실수·묶음을 만들고 다시 읽는다', () => {
  const buf = encode('/test', [
    { t: 's', v: '설교' },
    { t: 'i', v: -3 },
    { t: 'f', v: 0.75 },
    { t: 'b', v: Buffer.from([1, 2, 3, 4, 5]) },
    { t: 's', v: '' },
  ])
  expect(buf.length % 4).toBe(0)
  expect(decode(buf)).toEqual({
    address: '/test',
    args: ['설교', -3, 0.75, Buffer.from([1, 2, 3, 4, 5]), ''],
  })
})

test('인자 없는 질문은 OSC 규격 바이트와 같다', () => {
  expect(encode('/info')).toEqual(Buffer.from('/info\0\0\0,\0\0\0'))
  expect(decode(Buffer.from('/info\0\0\0'))).toEqual({ address: '/info', args: [] })
})

test('깨진 메시지는 오류로 알린다', () => {
  const ok = encode('/a', [{ t: 'b', v: Buffer.alloc(8) }])
  expect(() => decode(Buffer.alloc(0))).toThrow()
  expect(() => decode(Buffer.from('/info'))).toThrow()
  expect(() => decode(ok.subarray(0, ok.length - 4))).toThrow()
  expect(() => decode(encode('/a', [{ t: 'f', v: 1 }]).subarray(0, 8))).toThrow()
  const negative = Buffer.from(ok)
  negative.writeInt32BE(-4, 8)
  expect(() => decode(negative)).toThrow()
})
