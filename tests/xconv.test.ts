import { expect, test } from 'vitest'
import * as x from '../apps/desktop/src/mixer/xconv.ts'

test('페이더: 계획서 식의 기준점과 구간 경계', () => {
  for (const [f, db] of [
    [0, -Infinity],
    [0.0625, -60],
    [0.25, -30],
    [0.5, -10],
    [0.75, 0],
    [1, 10],
  ]) {
    expect(x.faderToDb(f)).toBeCloseTo(db, 6)
    expect(x.dbToFader(db)).toBeCloseTo(f, 3)
  }
})

test('페이더: 0–1023 모든 눈금이 왕복해도 그대로', () => {
  for (let i = 0; i <= 1023; i++)
    expect(x.dbToFader(x.faderToDb(i / 1023))).toBeCloseTo(i / 1023, 9)
})

test('뮤트는 이름과 반대: 1 = 소리 남, 0 = 뮤트', () => {
  expect(x.onToMuted(1)).toBe(false)
  expect(x.onToMuted(0)).toBe(true)
  expect(x.mutedToOn(true)).toBe(0)
  expect(x.mutedToOn(false)).toBe(1)
})

// 실제 X32 씬 파일에 적힌 값들: 눈금이 맞으면 같은 숫자가 나와야 한다
test.each([
  ['eqFreq', [240.5, 550.8, 1350, 7340], 0.005],
  ['eqQ', [1.2, 1.7, 2.3, 3.1], 0.05],
  ['hpfFreq', [173], 0.005],
  ['eqGain', [-9.75, -8.75, -5.75, -10], 0],
] as const)('%s: 믹서가 쓰는 눈금과 같다', (name, values, tolerance) => {
  const p = x[name]
  for (const v of values)
    expect(Math.abs(p.fromOsc(p.toOsc(v)) - v)).toBeLessThanOrEqual(v > 0 ? v * tolerance : 1e-9)
})

test.each([
  ['eqFreq', 20, 20000],
  ['eqQ', 10, 0.3],
  ['hpfFreq', 20, 400],
  ['eqGain', -15, 15],
  ['trim', -18, 18],
  ['headampGain', -12, 60],
] as const)('%s: 양 끝과 왕복', (name, lo, hi) => {
  const p = x[name]
  expect(p.fromOsc(0)).toBeCloseTo(lo, 6)
  expect(p.fromOsc(1)).toBeCloseTo(hi, 6)
  for (let i = 0; i <= 100; i++) {
    const f = p.toOsc(p.fromOsc(i / 100))
    expect(p.toOsc(p.fromOsc(f))).toBeCloseTo(f, 9)
  }
})

test('범위를 넘는 값은 끝값으로, 숫자가 아니면 오류', () => {
  expect(x.dbToFader(99)).toBe(1)
  expect(x.dbToFader(-200)).toBe(0)
  expect(x.headampGain.toOsc(100)).toBe(1)
  expect(x.eqFreq.toOsc(-5)).toBe(0)
  expect(x.eqFreq.toOsc(0)).toBe(0)
  expect(() => x.dbToFader(NaN)).toThrow()
  expect(() => x.eqGain.toOsc(NaN)).toThrow()
})
