import { expect, test } from 'vitest'
import { headampOf, socketsOf, type Values } from '../packages/shared/mixer.ts'
import * as p from '../apps/desktop/src/mixer/params.ts'

const read = (line: string) => Object.fromEntries(p.parseNode(line)!.values)

// 줄 모양은 실제 X32 씬 파일과 같다(이름만 바꿈)
test('채널 묶음을 사람이 읽는 값으로 푼다', () => {
  expect(read('/ch/01/config "설교 1" 52 RD 1\n')).toEqual({
    '/ch/01/config/name': '설교 1',
    '/ch/01/config/icon': 52,
    '/ch/01/config/color': 'RD',
    '/ch/01/config/source': 1,
  })
  expect(read('/ch/01/mix OFF   0.0 ON +0 OFF   -oo')).toEqual({
    '/ch/01/mix/on': false,
    '/ch/01/mix/fader': 0,
    '/ch/01/mix/st': true,
    '/ch/01/mix/pan': 0,
    '/ch/01/mix/mono': false,
    '/ch/01/mix/mlevel': -90,
  })
  expect(read('/ch/01/eq/4 PEQ 7k34 -10.0 3.1')).toEqual({
    '/ch/01/eq/4/type': 'PEQ',
    '/ch/01/eq/4/f': 7340,
    '/ch/01/eq/4/g': -10,
    '/ch/01/eq/4/q': 3.1,
  })
  expect(read('/ch/01/preamp +0.0 OFF ON 24 173')['/ch/01/preamp/hpf']).toBe(173)
  expect(read('/ch/01/mix/02 ON -10.0')).toEqual({
    '/ch/01/mix/02/on': true,
    '/ch/01/mix/02/level': -10,
  })
  expect(read('/ch/01/mix/01 ON -10.0 +0 EQ-> 0')['/ch/01/mix/01/pan']).toBe(0)
  expect(read('/ch/01/grp %01000000 %000010')).toEqual({
    '/ch/01/grp/dca': 64,
    '/ch/01/grp/mute': 2,
  })
  expect(read('/headamp/032 +25.0 ON')).toEqual({
    '/headamp/032/gain': 25,
    '/headamp/032/phantom': true,
  })
  expect(read('/main/st/mix ON   0.0 +0')['/main/st/mix/fader']).toBe(0)
})

test('모르는 묶음·모자란 값·숫자가 아닌 값은 버린다', () => {
  expect(p.parseNode('/fx/1 HALL')).toBeUndefined()
  expect(p.parseNode('')).toBeUndefined()
  expect(p.parseNode('/ch/01/mix ON')).toBeUndefined()
  expect(p.parseNode('/ch/01/mix ON abc ON +0 OFF -oo')).toBeUndefined()
  expect(p.readLeaf('/ch/01/mix/fader', '0.5')).toBeUndefined()
  expect(p.readLeaf('/ch/99/mix/fader', 0.5)).toBeUndefined()
})

test('값 하나짜리 알림도 같은 단위가 된다', () => {
  expect(p.readLeaf('/ch/01/mix/fader', 0.75)).toBeCloseTo(0)
  expect(p.readLeaf('/ch/01/mix/fader', 0)).toBe(-90)
  expect(p.readLeaf('/ch/01/mix/on', 0)).toBe(false)
  expect(p.readLeaf('/config/routing/IN/17-24', 4)).toBe('A1-8')
  expect(p.readLeaf('/ch/01/config/color', 1)).toBe('RD')
})

test('모든 주소: 쓴 값이 글자와 알림에서 같은 값으로 돌아온다', () => {
  expect(p.NODES.length).toBeGreaterThan(1300)
  for (const [address, kind] of p.LEAVES) {
    const raw = kind.osc === 's' ? '이름' : kind.osc === 'i' ? 1 : 0.5
    const value = kind.fromOsc(raw)
    const again = p.writeLeaf(address, value).v as number
    // 가장 거친 것은 6칸(컴프레서의 니)이다
    if (kind.osc === 'f') expect(Math.abs(again - 0.5), address).toBeLessThanOrEqual(0.1 + 1e-9)
    else expect(again, address).toBe(raw)
    // 글자로 적으면 반올림되지만, 다시 적으면 같은 글자여야 한다
    if (kind.osc !== 's')
      expect(kind.format(kind.parse(kind.format(value)))).toBe(kind.format(value))
  }
})

test('헤드앰프: 라우팅에 따라 본체·스테이지박스·사용자 지정으로 바뀐다', () => {
  const v: Values = {
    '/config/routing/routswitch': 'REC',
    '/config/routing/IN/1-8': 'AN1-8',
    '/config/routing/IN/9-16': 'UIN1-8',
    '/config/routing/IN/17-24': 'A1-8',
    '/config/routing/IN/25-32': 'CARD1-8',
    '/config/routing/PLAY/1-8': 'B1-8',
    '/config/userrout/in/02': 40,
    '/config/userrout/in/03': 0,
    '/ch/01/config/source': 1,
    '/ch/02/config/source': 18,
    '/ch/03/config/source': 10,
    '/ch/04/config/source': 11,
    '/ch/05/config/source': 25,
    '/ch/06/config/source': 33,
  }
  expect([1, 2, 3, 4, 5, 6, 7].map((c) => headampOf(v, c))).toEqual([
    0,
    33,
    39,
    undefined,
    undefined,
    undefined,
    undefined,
  ])
  expect(headampOf({ ...v, '/config/routing/routswitch': 'PLAY' }, 1)).toBe(80)
  const out = { '/outputs/main/03/src': 6, '/outputs/main/07/src': 1, '/outputs/main/08/src': 2 }
  const all = { ...v, ...out, '/outputs/main/11/src': 14, '/outputs/aux/05/src': 14, '/outputs/aux/01/src': 20 } // prettier-ignore
  const ids = ['ch/01', 'ch/02', 'ch/05', 'main/st', 'bus/03', 'bus/11', 'mtx/01', 'bus/04']
  expect(ids.map((id) => socketsOf(all, id))).toEqual([
    '본체 입력 1',
    '무대 박스(AES50 A) 입력 2',
    '',
    '출력 7·출력 8',
    '출력 3',
    'AUX 출력 5',
    'AUX 출력 1',
    '',
  ])
})

test('게이트와 컴프레서 줄을 읽고, 같은 눈금으로 되쓴다', () => {
  const gate = read('/ch/01/gate ON GATE -61.0 20.0 4 50.2  258 0')
  expect(gate).toMatchObject({
    '/ch/01/gate/thr': -61,
    '/ch/01/gate/range': 20,
    '/ch/01/gate/attack': 4,
    '/ch/01/gate/release': 258,
  })
  const dyn = read('/ch/01/dyn ON COMP PEAK LOG -32.5 2.5 3 1.50 6 10.0  151 POST 0 100 OFF')
  expect(dyn).toMatchObject({
    '/ch/01/dyn/thr': -32.5,
    '/ch/01/dyn/ratio': 2.5,
    '/ch/01/dyn/knee': 3,
    '/ch/01/dyn/mgain': 1.5,
    '/ch/01/dyn/release': 151,
  })
  // 글자로 읽은 값이 눈금에 맞춘 값과 같아 보여야 범위와 눈금 수가 맞는 것이다
  for (const [a, v] of Object.entries({ ...gate, ...dyn }))
    expect(p.looksSame(a, p.normalize(a, v)!, v), a).toBe(true)
  expect(p.normalize('/ch/01/dyn/ratio', 3.4)).toBe(3)
  expect(p.writeLeaf('/ch/01/dyn/ratio', 100)).toEqual({ t: 'i', v: 11 })
})
