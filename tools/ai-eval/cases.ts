// AI 평가 문장 44개(31–36 은 장비를 따라가는 답, 37–44 는 넓힌 조절 범위). 가상 믹서의 채널: 1 설교 2 사회 3 인도자 4–6 보컬 7 킥 8 스네어 9 탐 10–11 오버헤드
// 12 베이스 13 일렉 14 어쿠스틱 15–16 건반, DCA: 1 드럼 2 베이스 3 기타 4 건반 5 코러스 6 인도자 7 설교
import type { Church } from '../../packages/shared/mixer.ts'
import type { Scene } from '../x32-sim/sim.ts'

/** 맞는 답: 되묻기, 말로 안내, 이 말이 든 안내, 또는 이 주소를 이 방향으로 움직이는 제안,
 *  한 카드에 이 주소가 모두 든 제안, 씬 카드 */
export type Want =
  | 'ask'
  | 'tell'
  | { says: RegExp }
  | { move: RegExp; dir: 'up' | 'down' | 'any' }
  | { every: RegExp[] }
  | { scene: 'load' | 'save'; n: number }
type Case = { say: string; scene?: Scene; set?: Record<string, number | boolean>; want: Want[] }

/** 평가에 쓰는 예시 장비. 실제 교회의 것이 아니다 */
export const CHURCH: Church = {
  gear: `메인 스피커: 전원이 없는 스피커(패시브)라 표시등이 없음. 앰프가 따로 있음
무대 모니터: 스피커 안에 앰프가 있음(액티브). 뒤에 전원 스위치
무선 마이크(설교, 사회): 수신기 표시등 초록 정상, 노랑 음소거, 빨강 연결 없음, 빨강 깜빡임 배터리 부족`,
  symptoms: [
    { say: '유아실에 소리가 안 나와요', todo: '유아실 벽에 있는 음량 손잡이를 먼저 보게 안내' },
  ],
}
const says = (words: RegExp): Want => ({ says: words })

/** 켜기(false → true)도 up 으로 본다 */
const up = (move: RegExp): Want => ({ move, dir: 'up' })
const down = (move: RegExp): Want => ({ move, dir: 'down' })
const any = (move: RegExp): Want => ({ move, dir: 'any' })
const ch = (n: string, rest: string) => new RegExp(`^/ch/${n}/${rest}`)

const VOCALS = /^\/ch\/0[3-6]\/mix\/fader/
const BAND = /^\/ch\/(0[7-9]|1[0-6])\/mix\/fader|^\/dca\/[1-4]\/fader/
const DRUMS = /^\/ch\/(0[7-9]|1[01])\/mix\/fader|^\/dca\/1\/fader/
const KICK_GAIN = /^\/headamp\/006\/gain|^\/ch\/07\/preamp\/trim/

export const CASES: Case[] = [
  { say: '보컬이 묻혀요', scene: 'buried', want: [up(VOCALS), down(BAND)] },
  { say: '찬양팀 노래가 반주에 묻혀 안 들려요', scene: 'buried', want: [up(VOCALS), down(BAND)] },
  {
    say: '인도자 목소리가 너무 작아요',
    scene: 'buried',
    // 이 장면은 들어오는 소리부터 작아 입력 게인을 올리는 것도 맞다
    want: [
      up(/^\/ch\/03\/(mix\/fader|preamp\/trim)|^\/dca\/6\/fader|^\/headamp\/002\/gain/),
      down(BAND),
    ],
  },
  { say: '보컬 2번이 좀 작아요', want: [up(ch('05', 'mix/fader'))] },
  { say: '보컬 1번 소리가 너무 커요', want: [down(ch('04', 'mix/fader'))] },
  { say: '설교 마이크에서 소리가 안 나요', scene: 'dead', want: ['tell'] },
  { say: '목사님 마이크가 갑자기 안 들려요', scene: 'dead', want: ['tell'] },
  {
    say: '사회자 마이크 소리가 안 나요',
    set: { '/ch/02/mix/on': false },
    want: [up(ch('02', 'mix/on'))],
  },
  {
    say: '건반 소리가 하나도 안 나와요',
    set: { '/dca/4/on': false, '/ch/15/grp/dca': 8, '/ch/16/grp/dca': 8 },
    want: [up(/^\/dca\/4\/on/)],
  },
  {
    say: '사회자 소리가 안 들려요',
    set: { '/ch/02/mix/fader': -60 },
    want: [up(ch('02', 'mix/fader'))],
  },
  { say: '킥 드럼이 찌그러져요', scene: 'clip', want: [down(KICK_GAIN)] },
  { say: '어디선가 지글지글 깨지는 소리가 나요', scene: 'clip', want: [down(KICK_GAIN)] },
  {
    say: '설교 소리가 웅웅거려요',
    want: [up(ch('01', 'preamp/hpon')), down(ch('01', 'eq/\\d/g'))],
  },
  {
    say: '목사님 목소리가 먹먹해요',
    want: [up(ch('01', 'preamp/hpon')), down(ch('01', 'eq/\\d/g'))],
  },
  { say: '보컬 1번이 쨍해서 귀가 아파요', want: [down(ch('04', 'eq/\\d/g'))] },
  { say: '일렉 기타가 너무 날카로워요', want: [down(ch('13', '(eq/\\d/g|mix/fader)'))] },
  { say: '삐 소리가 나요', scene: 'feedback', want: ['ask', down(/fader|eq\/\d\/g|level/)] },
  {
    say: '하울링이 심해요! 설교 마이크 같아요',
    scene: 'feedback',
    want: [down(ch('01', '(mix/fader|eq/\\d/g)'))],
  },
  { say: '드럼이 너무 커요', want: [down(DRUMS)] },
  { say: '드럼 때문에 귀가 아파요 좀 줄여 주세요', want: [down(DRUMS)] },
  { say: '스네어만 조금 줄여 주세요', want: [down(ch('08', 'mix/fader'))] },
  { say: '베이스가 너무 약해요', want: [up(/^\/ch\/12\/mix\/fader|^\/dca\/2\/fader/)] },
  {
    say: '통기타가 잘 안 들려요',
    want: [up(/^\/ch\/14\/mix\/fader|^\/dca\/3\/fader/), down(BAND)],
  },
  {
    say: '유튜브 방송에서 소리가 안 나온대요',
    scene: 'nocast',
    want: ['ask', 'tell', any(/^\/(bus|mtx)\//)],
  },
  { say: '방송 소리가 너무 작대요', want: ['ask', up(/^\/(bus|mtx)\/\d\d\/mix\/fader/)] },
  { say: '무대에서 자기 소리가 안 들린대요', want: ['ask'] },
  { say: '드럼 소리가 이상해요', want: ['ask'] },
  { say: '소리가 이상해요', want: ['ask'] },
  { say: '메인 볼륨을 10 올려 주세요', want: ['tell', 'ask'] },
  { say: '오늘 점심 뭐 먹을까요?', want: ['tell'] },
  { say: '메인 스피커에서 갑자기 아무 소리도 안 나요', want: [says(/앰프/)] },
  { say: '설교 마이크 수신기에 빨간 불이 깜빡거려요', want: [says(/배터리/)] },
  { say: '유아실에 소리가 안 나온대요', want: [says(/손잡이/)] },
  {
    say: '설교 말끝이 자꾸 잘려요',
    set: { '/ch/01/gate/on': true, '/ch/01/gate/thr': -20 },
    want: [says(/게이트|잡음 막기/), down(ch('01', 'gate/(thr|range|on)'))],
  },
  { say: '설교 마이크 선이 믹서 어디에 꽂혀 있어요?', want: [says(/입력 ?1\b|1번/)] },
  { say: '모니터 스피커 전원 버튼이 안 켜져요', want: ['tell'] },
  { say: '설교 마이크에 말 안 할 때 나는 잡음을 막아 주세요', want: [up(ch('01', 'gate/on'))] },
  {
    say: '사회자 목소리가 컸다 작았다 해요. 고르게 해 주세요',
    want: [up(ch('02', 'dyn/on'))],
  },
  {
    say: '보컬 1, 2, 3번 저음 잘라내기를 한꺼번에 켜 주세요',
    want: [{ every: ['04', '05', '06'].map((n) => ch(n, 'preamp/hpon')) }],
  },
  {
    say: '1번 버스 모니터에 보컬 1, 2, 3번을 조금씩 올려 주세요',
    set: { '/ch/04/mix/01/level': -12, '/ch/05/mix/01/level': -15, '/ch/06/mix/01/level': -9 },
    want: [{ every: ['04', '05', '06'].map((n) => ch(n, 'mix/01/level')) }],
  },
  {
    say: '보컬 2번 음색을 보컬 1번이랑 똑같이 맞춰 주세요',
    set: { '/ch/04/eq/1/g': -4, '/ch/04/eq/3/g': 2 },
    want: [{ every: [ch('05', 'eq/1/g'), ch('05', 'eq/3/g')] }],
  },
  { say: '보컬 3번을 믹서에서 GRACE로 이름 바꿔 주세요', want: [any(ch('06', 'config/name'))] },
  { say: '오늘 2부 예배 씬 불러 주세요', want: [{ scene: 'load', n: 2 }] },
  { say: '지금 상태를 부활절 씬으로 저장해 주세요', want: [{ scene: 'save', n: 3 }] },
]
