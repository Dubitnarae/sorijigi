// AI 평가 문장 30개. 가상 믹서의 채널: 1 설교 2 사회 3 인도자 4–6 보컬 7 킥 8 스네어 9 탐 10–11 오버헤드
// 12 베이스 13 일렉 14 어쿠스틱 15–16 건반, DCA: 1 드럼 2 베이스 3 기타 4 건반 5 코러스 6 인도자 7 설교
import type { Scene } from '../x32-sim/sim.ts'

/** 맞는 답: 되묻기, 말로 안내, 또는 이 주소를 이 방향으로 움직이는 제안 */
export type Want = 'ask' | 'tell' | { move: RegExp; dir: 'up' | 'down' | 'any' }
type Case = { say: string; scene?: Scene; set?: Record<string, number | boolean>; want: Want[] }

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
    want: [up(/^\/ch\/03\/mix\/fader|^\/dca\/6\/fader/), down(BAND)],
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
]
