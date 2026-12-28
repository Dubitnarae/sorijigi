// 배우기 모드의 설명. 인터넷이 없어도 보이고, 더 자세한 것은 소리길 매뉴얼로 잇는다.
import type { Symptom } from './mixer.ts'
import content from './sorigil.json' with { type: 'json' }

type CheckItem = { id: string; text: string; critical?: boolean; detail?: string }
export type Trouble = {
  id: string
  title: string
  start: string
  /** ask 는 묻는 것, do 는 해 볼 것. 둘 중 하나만 있다 */
  nodes: Record<
    string,
    { ask?: string; do?: string; options: { label: string; next?: string; end?: string }[] }
  >
}
// shortcut: 소리길 글에 사진(photo, hotspot)이 붙어도 보이지 않음. 소리길이 장비 사진을 넣으면 함께 가져온다
/** 믹서로는 알 수 없는 것(전원, 배터리, 마이크 위치)을 짚어 주는 글. 원본은 소리길이다(npm run sorigil) */
export const {
  checklist: CHECKLIST,
  troubles: TROUBLES,
  leader: LEADER,
} = content as unknown as {
  checklist: { title: string; sections: { title: string; items: CheckItem[] }[] }
  troubles: Trouble[]
  leader: string
}
export const CHECK_ITEMS = CHECKLIST.sections.flatMap((s) => s.items)
/** 진단한 증상에 맞는 안내 */
export const GUIDES: Partial<Record<Symptom, string>> = {
  feedback: 'howling',
  quiet: 'no-sound',
}

const MANUAL = 'https://dubitnarae.github.io/sorigil/#/'

export type Lesson = { title: string; text: string; link: string }
const LESSONS: [RegExp, Lesson][] = [
  [
    /^\/headamp\/\d+\/gain$|\/trim$/,
    {
      title: '입력 게인',
      text: '마이크 소리를 믹서로 들여보내는 입구의 크기입니다. 너무 크면 찌그러지고 너무 작으면 잡음이 커집니다. 입구에서 찌그러진 소리는 페이더를 내려도 고쳐지지 않습니다. 음량은 게인이 아니라 페이더로 맞춥니다.',
      link: `${MANUAL}glossary`,
    },
  ],
  [
    /\/preamp\/(hpon|hpf)$/,
    {
      title: '저음 잘라내기(하이패스 필터)',
      text: '정한 주파수보다 낮은 소리를 깎습니다. 말씀·보컬 마이크에 켜 두면 바닥 울림과 손잡이 소리가 줄어듭니다. 베이스와 킥에는 보통 켜지 않습니다.',
      link: `${MANUAL}glossary`,
    },
  ],
  [
    /\/eq\//,
    {
      title: '음색 조절(EQ)',
      text: '주파수(소리의 높낮이)마다 크기를 따로 바꿉니다. 올리기보다 깎기를 먼저, 한 번에 2–3 dB씩 합니다. 폭(Q) 숫자가 클수록 좁게 깎여서, 삐 소리처럼 한 음만 줄일 때는 크게 잡습니다.',
      link: `${MANUAL}eq`,
    },
  ],
  [
    /\/gate\//,
    {
      title: '잡음 막기(게이트)',
      text: '기준보다 작은 소리가 들어올 때 그 채널을 줄여 잡음을 막습니다. 기준이 너무 높으면 말끝이나 작은 말이 끊깁니다. 말할 때는 열리고 쉴 때만 닫히는 자리를 찾습니다.',
      link: `${MANUAL}glossary`,
    },
  ],
  [
    /\/dyn\//,
    {
      title: '소리 눌러 주기(컴프레서)',
      text: '기준보다 큰 소리를 비율만큼 눌러, 큰 말과 작은 말의 차이를 줄입니다. 3:1은 기준을 3 dB 넘은 소리를 1 dB만 넘게 합니다. 너무 누르면 답답하고, 누른 뒤에 다시 키우면 삐 소리가 나기 쉽습니다.',
      link: `${MANUAL}glossary`,
    },
  ],
  [
    /^\/ch\/\d\d\/mix\/\d\d\//,
    {
      title: '모니터로 보내는 양(센드)',
      text: '무대에서 듣는 소리는 예배당 소리와 따로 만듭니다. 센드는 이 채널을 그 모니터에 얼마나 보낼지 정합니다. 모니터가 크면 마이크로 다시 들어가 삐 소리가 나기 쉽습니다.',
      link: `${MANUAL}glossary`,
    },
  ],
  [
    /^\/dca\//,
    {
      title: 'DCA(묶음 페이더)',
      text: '여러 채널을 한 손잡이로 함께 움직입니다. 묶인 채널끼리의 균형은 그대로 두고 전체 크기만 바뀝니다. 드럼이나 코러스처럼 여럿이 한 덩어리일 때 편합니다.',
      link: `${MANUAL}glossary`,
    },
  ],
  [
    /\/on$|^\/config\/mute\//,
    {
      title: '뮤트(소리 끄기)',
      text: '소리가 안 날 때는 채널 뮤트, DCA 뮤트, 뮤트 그룹 세 곳을 봅니다. 하나라도 뮤트되어 있으면 들리지 않습니다. 뮤트를 풀 때는 페이더를 조금 내려 두면 갑자기 큰 소리가 나지 않습니다.',
      link: `${MANUAL}trouble/no-sound`,
    },
  ],
  [
    /\/(fader|level)$/,
    {
      title: '페이더',
      text: '소리 크기를 맞추는 손잡이입니다. 0 dB가 기준 자리이고, 3 dB는 들어서 알 만한 차이입니다. 하나를 키우기 전에 다른 소리를 줄일 수 있는지 먼저 봅니다. 전체가 커지면 삐 소리가 나기 쉽습니다.',
      link: `${MANUAL}glossary`,
    },
  ],
]

/** 카드에 나온 항목들의 설명. 같은 설명은 한 번만 */
export const lessons = (addresses: string[]): Lesson[] => [
  ...new Set(addresses.flatMap((a) => LESSONS.find(([re]) => re.test(a))?.[1] ?? [])),
]
