// 안전 규칙 표. 가상 믹서가 필요 없어 엔진 시험과 나눠 둔다
import { expect, test } from 'vitest'
import { check, type Check } from '../apps/desktop/src/engine/rules.ts'
import { DEFAULT_LIMITS } from '../packages/shared/mixer.ts'

const FADER = '/ch/04/mix/fader'
const base: Check = {
  address: FADER,
  to: 0,
  now: 0,
  before: 0,
  role: 'admin',
  source: 'manual',
  service: false,
  limits: DEFAULT_LIMITS,
  isProtected: false,
}
test.each<[string, Partial<Check>, 'no' | 'confirm' | undefined]>([
  ['페이더 +6', { to: 6 }, undefined],
  ['페이더 +7', { to: 7 }, 'no'],
  ['예배 중 페이더 +4', { to: 4, service: true }, 'no'],
  ['손으로 내리기는 자유', { to: -90 }, undefined],
  ['AI 제안은 내리기도 한도', { to: -7, source: 'proposal' }, 'no'],
  ['맨 아래에서 -24까지', { now: -90, before: -90, to: -24 }, undefined],
  ['맨 아래에서 0으로', { now: -90, before: -90, to: 0 }, 'no'],
  ['내렸다가 제자리로', { now: -20, before: 0, to: 0 }, undefined],
  // 되돌리기로 커진 직후처럼 30초 전 값이 낮아도, 줄이는 것은 바로 된다
  ['갑자기 커진 것을 조금 내리기', { now: 0, before: -40, to: -5 }, undefined],
  ['예배 중 갑자기 커진 것을 조금 내리기', { now: 6, before: 0, to: 5, service: true }, undefined],
  ['갑자기 커진 것을 더 올리기', { now: 0, before: -40, to: 2 }, 'no'],
  ['AI: 갑자기 커진 것을 내리기', { now: 0, before: -40, to: -5, source: 'proposal' }, 'no'],
  ['게인 +4', { address: '/headamp/000/gain', now: 20, before: 20, to: 24 }, 'no'],
  ['EQ 세기 -5', { address: '/ch/01/eq/1/g', to: -5 }, 'no'],
  ['예배 중 EQ 주파수', { address: '/ch/01/eq/1/f', to: 500, service: true }, 'no'],
  ['모니터 센드 +4', { address: '/ch/01/mix/03/level', to: 4 }, 'no'],
  ['DCA +5', { address: '/dca/1/fader', to: 5 }, 'no'],
  ['하이패스 150', { address: '/ch/01/preamp/hpf', now: 80, to: 150 }, undefined],
  ['하이패스 200', { address: '/ch/01/preamp/hpf', now: 80, to: 200 }, 'no'],
  ['하이패스 173에서 160', { address: '/ch/01/preamp/hpf', now: 173, to: 160 }, undefined],
  ['예배 중 하이패스 끄기', { address: '/ch/01/preamp/hpon', to: false, service: true }, 'no'],
  ['뮤트 켜기', { address: '/ch/01/mix/on', now: true, to: false }, undefined],
  ['뮤트 해제', { address: '/ch/01/mix/on', now: false, to: true }, 'confirm'],
  ['뮤트 그룹 해제', { address: '/config/mute/1', now: true, to: false }, 'confirm'],
  ['메인: 봉사자', { address: '/main/st/mix/fader', to: -1, role: 'volunteer' }, 'no'],
  ['메인: AI', { address: '/main/st/mix/fader', to: -1, source: 'proposal' }, 'no'],
  ['메인: 예배 중 관리자', { address: '/main/st/mix/on', to: false, service: true }, 'no'],
  ['메인: 관리자', { address: '/main/st/mix/fader', to: -1 }, undefined],
  ['팬텀: 관리자', { address: '/headamp/000/phantom', to: true }, 'confirm'],
  ['팬텀: AI', { address: '/headamp/000/phantom', to: true, source: 'proposal' }, 'no'],
  ['보호 채널: 봉사자', { isProtected: true, role: 'volunteer', to: 1 }, 'no'],
  ['보호 채널: AI', { isProtected: true, source: 'proposal', to: 1 }, 'no'],
  ['AI: 메인이 클 때 올리기', { source: 'proposal', hot: true, to: 1 }, 'no'],
  [
    'AI: 메인이 클 때 소리 켜기',
    { address: '/ch/01/mix/on', source: 'proposal', hot: true, now: false, to: true },
    'no',
  ],
  ['AI: 메인이 클 때 내리기', { source: 'proposal', hot: true, to: -1 }, undefined],
  ['손: 메인이 클 때 올리기', { hot: true, to: 1 }, undefined],
  ['AI: 무신호 채널 올리기', { source: 'proposal', silent: true, to: 1 }, 'no'],
  [
    'AI: 무신호 채널 켜기',
    { address: '/ch/01/mix/on', source: 'proposal', silent: true, now: false, to: true },
    'confirm',
  ],
  ['AI: 모니터 센드', { address: '/ch/01/mix/03/level', source: 'proposal', to: 2 }, 'confirm'],
  ['신고자', { role: 'reporter', to: -1 }, 'no'],
  ['신고자 되돌리기', { role: 'reporter', to: -1, source: 'restore' }, 'no'],
  ['라우팅', { address: '/config/routing/IN/1-8', to: 'A1-8' }, 'no'],
])('규칙: %s', (_, c, need) => expect(check({ ...base, ...c })?.need).toBe(need))

test('손으로 하다 한도에 걸리면 다른 길을 알려 주고, AI 에게는 이유만 준다', () => {
  const text = (c: Partial<Check>) => check({ ...base, to: 9, ...c })!.text
  expect(text({})).toMatch(/본체.*기록 탭/)
  expect(text({ source: 'proposal' })).toBe('한 번에 6 dB까지만 바꿀 수 있습니다.')
})
