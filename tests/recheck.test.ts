import { expect, test } from 'vitest'
import { compare, metersOf, type Heard } from '../apps/desktop/src/ai/recheck.ts'
import type { MeterSummary, Values } from '../packages/shared/mixer.ts'

const values: Values = {
  '/config/routing/routswitch': 'REC',
  '/config/routing/IN/1-8': 'AN1-8',
  '/ch/04/config/source': 4,
  '/ch/04/config/name': '보컬 1',
}
const db = (average: number, clips = 0): MeterSummary => ({
  peak: average + 6,
  average,
  clips,
  noSignal: average < -60,
})
const heard = (main: number, ch?: MeterSummary, hz: number[] = []): Heard => ({
  levels: [...(ch ? [['ch/04', ch] as [string, MeterSummary]] : []), ['main', db(main)]],
  hz,
})

test('바꾼 것이 드러나는 미터를 고른다', () => {
  expect(metersOf(values, ['/ch/04/mix/fader', '/ch/04/eq/2/g', '/dca/1/fader'])).toEqual(['main'])
  expect(metersOf(values, ['/headamp/003/gain', '/ch/04/mix/fader'])).toEqual(['ch/04', 'main'])
  expect(metersOf(values, ['/ch/04/mix/on'])).toEqual(['ch/04', 'main'])
  expect(metersOf(values, ['/ch/04/mix/03/level', '/bus/11/mix/fader'])).toEqual([
    'bus/03',
    'bus/11',
    'main',
  ])
})

test('새로 생긴 문제만 나쁘다고 알린다', () => {
  const fine = compare(values, heard(-20), heard(-18))!
  expect(fine).toEqual({ text: '잰 크기: 메인 -20 → -18 dB', bad: false })
  // 앞에서도 울리던 음은 이 변경 탓이 아니다
  expect(compare(values, heard(-20, undefined, [2500]), heard(-20, undefined, [2600]))!.bad).toBe(
    false,
  )
  const ring = compare(values, heard(-20, undefined, [500]), heard(-20, undefined, [2500]))!
  expect(ring).toMatchObject({ bad: true, text: expect.stringContaining('2500 Hz') })
  const clip = compare(values, heard(-20, db(-10)), heard(-20, db(-3, 2)))!
  expect(clip).toMatchObject({ bad: true, text: expect.stringContaining('채널 4 보컬 1: 새로') })
  const silent = compare(values, heard(-20, db(-90)), heard(-20, db(-90)))!
  expect(silent).toMatchObject({ bad: true, text: expect.stringContaining('들어오는 소리가 없') })
  expect(
    compare(values, { levels: [], hz: [] }, { levels: [['main', undefined]], hz: [] }),
  ).toEqual({ text: expect.stringContaining('읽지 못해'), bad: false })
})
