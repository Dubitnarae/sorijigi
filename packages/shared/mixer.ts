// 앱과 화면이 함께 쓰는 믹서 상태 형식. 주소는 X32 의 OSC 주소 그대로, 값은 사람이 읽는 단위(dB·Hz·켜짐).

export type Value = string | number | boolean
export type Values = Record<string, Value>

/** 페이더가 맨 아래(-∞)일 때의 dB. JSON 에 -Infinity 를 담을 수 없어 이 값을 쓴다 */
export const OFF_DB = -90

export type MixerInfo = { ip: string; name: string; model: string; firmware: string }
export type MixerStatus = {
  phase: 'offline' | 'syncing' | 'ready'
  host: string
  /** 전체 읽기 진행률 0–1 */
  progress: number
  model: string
  firmware: string
  /** 여러 번 물어도 답이 없던 묶음 */
  missing: string[]
}

export type Role = 'admin' | 'volunteer' | 'reporter'
export type Who = { name: string; role: Role }
export const ROLES: Record<Role, string> = {
  admin: '관리자',
  volunteer: '봉사자',
  reporter: '신고자',
}
export const PC_NAME = '방송실 PC'
/** local: 방송실 PC 의 창인지(원격 기기가 아닌지) */
/** support: 원격 지원 링크로 들어온 개발자. 보기와 제안만 한다 */
export type Me = Who & { local: boolean; support?: boolean }
export const SUPPORT_NAME = '원격 지원'
export type SupportState = {
  /** retrying: 한 번 이상 실패해 다시 여는 중 */
  stage: 'starting' | 'retrying' | 'on'
  /** 열쇠가 든 주소. 이것만 있으면 들어올 수 있다 */
  url: string
  until: number
  /** 지금 보고 있는 화면 수 */
  watching: number
}

/** 빠른 버튼. AI 없이 진단할 수 있는 증상 */
export const SYMPTOMS = {
  quiet: '잘 안 들려요',
  loud: '너무 커요',
  feedback: '삐 소리가 나요(하울링)',
  buried: '보컬이 묻혀요',
  clip: '소리가 찌그러져요',
  broadcast: '방송 소리가 이상해요',
}
export type Symptom = keyof typeof SYMPTOMS
export const PLACES = ['앞', '중간', '뒤', '방송', '무대'] as const
export type Place = (typeof PLACES)[number]
export type QuickPick = { symptom: Symptom; place: Place | '' }
export const quickText = ({ symptom, place }: QuickPick) =>
  `${place && `${place}에서 들었을 때: `}${SYMPTOMS[symptom]}`

/** quick 이 있으면 빠른 버튼으로 보낸 신고라 바로 진단할 수 있다 */
export type Report = { id: number; at: number; who: string; text: string; quick?: QuickPick }
/** 방송실에서 확인한 신고. 신고한 그 기기에만 보낸다 */
export type Noted = { id: number; at: number; text: string }
export type RemoteState = {
  on: boolean
  /** 태블릿에서 열 주소. 앞의 것일수록 맞을 가능성이 크다 */
  urls: string[]
  /** PIN 을 정해 둔 역할 */
  pins: Role[]
  devices: {
    id: number
    name: string
    role: Role
    ip: string
    at: number
    /** 마지막으로 이어지거나 끊긴 때 */
    seen: number
    online: boolean
  }[]
  error?: string
}
/** found: 받을지 묻는 중, ready: 프로그램을 끄면 설치 */
export type UpdateState = {
  version: string
  notes: string
  stage: 'found' | 'loading' | 'ready'
  percent: number
}
export type Source = 'manual' | 'proposal' | 'restore'
export type ChangeItem = { address: string; value: Value }
/** 되돌리기가 남기는 이유. 프리셋·스냅샷 복원도 source 가 restore 라 이것으로 가른다 */
export const UNDO = '되돌리기'
/** 변경 이력 한 줄. 되돌리기는 before 로 한다 */
export type LogEntry = {
  id: number
  at: number
  who: string
  source: Source
  reason: string
  items: { address: string; before: Value; after: Value }[]
  /** failed: 다시 읽어 보니 원하는 값이 아니었던 변경 */
  result: 'ok' | 'failed'
  undone: boolean
}
/** confirm: 한 번 더 확인하고 confirmed 로 다시 보내면 된다 */
export type ChangeResult =
  /** note: 바뀌었지만 알려야 할 것(기록을 남기지 못함) */
  | { ok: true; entry: LogEntry | null; note?: string }
  | { ok: false; need: 'confirm' | 'no'; text: string }
/** 예배 전 점검에서 찾은 것. bad 가 아니면 알아 두면 되는 것 */
export type Finding = { bad: boolean; text: string }
/** scene 은 마지막으로 부른 씬(읽지 못하면 빈 글), baseAt 은 기준을 저장한 때.
 *  gainsOnly 는 게인만 저장하던 v0.13 까지의 기준이라 나머지는 견주지 못했다는 뜻.
 *  slot 은 어느 예배로 점검했는지(공통이면 빈 글), own 은 그 예배에 따로 저장한 기준을 썼는지 */
export type Precheck = {
  scene: string
  slot: string
  own: boolean
  baseAt: number | null
  gainsOnly: boolean
  findings: Finding[]
}
/** 체크한 항목 id 마다 누가 언제 했는지 */
export type Checks = Record<string, { who: string; at: number }>
/** 체크리스트 아래에 적는 글. note 는 특이사항, next 는 다음 사람에게 */
export type Notes = { note: string; next: string }
export const NOTE_MAX = 500
export const CONTACT_MAX = 100
/** 지난번에 적은 「다음 사람에게」. day 는 적은 날(2026-12-27) */
export type LastNext = { day: string; next: string }
export type Snapshot = { id: number; at: number; reason: string }
/** 프리셋에 담는 범위 */
export const SCOPES = {
  all: '전체',
  mix: '페이더·뮤트·팬',
  tone: '게인·음색(EQ)·게이트·컴프레서',
  monitor: '모니터로 보내는 양',
}
export type Scope = keyof typeof SCOPES
/** 예배별 프리셋. 믹서 씬과 별개로 이 프로그램에만 저장한다 */
export type Preset = { id: number; at: number; name: string; scope: Scope }
/** 예배 시간표 한 칸. day 는 0(일)–6(토), 시각은 "09:00" */
/** scene 은 관리자가 정해 둔, 이 예배에 부를 믹서 씬 번호 */
export type Slot = { day: number; start: string; end: string; name: string; scene?: number }
export const DAYS = [...'일월화수목금토']
/** 시작 시각으로 구분한다. 이름이나 끝나는 시각을 고쳐도 같은 예배다 */
export const slotId = (s: Slot) => `${s.day} ${s.start}`
export const slotText = (s: Slot) => `${s.name || '예배'}(${DAYS[s.day]} ${s.start})`
/** 지금 하고 있거나 오늘 다음에 있을 예배 */
export function slotNext(slots: Slot[], now = new Date()): Slot | undefined {
  const time = `${two(now.getHours())}:${two(now.getMinutes())}`
  return slots
    .filter((s) => s.day === now.getDay() && time < s.end)
    .sort((a, b) => a.start.localeCompare(b.start))[0]
}
/** 믹서 안에 저장된 씬 */
export type SceneInfo = { n: number; name: string }
export const SCENE_MAX = 99
/** 믹서 화면은 영문·숫자만 보여 준다 */
export const SCENE_NAME = /^[\x20-\x7e]{1,16}$/
/** 씬 부르기·저장. 사람이 본 것과 믹서가 다르면 하지 않는다: load 의 name 은 부를 씬의 이름,
 *  save 의 old 는 덮어쓸 씬의 이름(빈 칸이면 없음) */
export type SceneAct =
  { do: 'load'; n: number; name: string } | { do: 'save'; n: number; name: string; old?: string }
/** 변경 이력에 남는 이유. 씬은 바뀐 값을 하나하나 적지 않는다 */
export const sceneText = ({ do: what, n, name }: SceneAct) =>
  ['씬', two(n), name, what === 'load' ? '부르기' : '저장'].filter(Boolean).join(' ')
export const isSceneLoad = (e: LogEntry) => !e.items.length && e.reason.endsWith('부르기')
/** 다음 봉사자에게 남기는 요약. from–at 동안의 변경. ai 는 AI 가 다시 쓴 글 */
export type Handover = { from: number; at: number; text: string; ai?: string }
/** 복원하면 바뀔 항목. blocked 면 이유를 적고 복원에서 뺀다 */
export type DiffItem = { address: string; from: Value; to: Value; blocked?: string }

/** 데모 모드에서 흉내 내는 상황 */
export const SCENES = {
  normal: '평소',
  clip: '7번 채널이 찌그러짐',
  feedback: '하울링(삐 소리)',
  buried: '보컬이 묻힘(3–6번)',
  dead: '1번 마이크 무신호',
  nocast: '방송 무음(버스 16)',
}
export type Scene = keyof typeof SCENES

export type Limits = Record<
  'fader' | 'gain' | 'eqGain' | 'send' | 'group' | 'total',
  [number, number]
>
/** [평상시, 예배 모드] dB. total 은 같은 항목의 30초 누적 */
export const DEFAULT_LIMITS: Limits = {
  fader: [6, 3],
  gain: [3, 2],
  eqGain: [4, 3],
  send: [3, 2],
  group: [4, 2],
  total: [6, 4],
}

export const KINDS =
  '설교,사회,보컬,코러스,킥,스네어,탐,심벌,베이스,일렉 기타,어쿠스틱 기타,건반,악기,재생 음원,기타'.split(
    ',',
  )
/** 사람 목소리인 종류 */
export const VOICES = ['설교', '사회', '보컬', '코러스']
/** 믹서에 적힌 이름으로 종류를 짐작한다. 맞지 않으면 사람이 고친다 */
const GUESS: [RegExp, string][] = [
  [/설교|목사|pastor|sermon/i, '설교'],
  [/사회|대표기도|mc\b/i, '사회'],
  [/코러스|bgv|choir|성가/i, '코러스'],
  [/보컬|인도|싱어|vo[cx]|leader|singer/i, '보컬'],
  [/킥|kick|^bd/i, '킥'],
  [/스네어|snare|^sn\b/i, '스네어'],
  [/탐|\btom/i, '탐'],
  [/오버|심벌|하이햇|over|^oh|hat|\bhh/i, '심벌'],
  [/베이스|bass/i, '베이스'],
  [/일렉|elec|e\.?g(tr)?\b/i, '일렉 기타'],
  [/어쿠|통기타|aco|a\.?g(tr)?\b/i, '어쿠스틱 기타'],
  [/건반|피아노|신디|key|piano|syn/i, '건반'],
  [/pc|노트북|music|play|bgm/i, '재생 음원'],
]
export const guessKind = (name: string) => GUESS.find(([re]) => re.test(name))?.[1] ?? ''
export const BUS_KINDS = '모니터,방송 송출,녹음,이펙트,스피커,기타'.split(',')
/** 채널(ch/01)·버스(bus/01)에 사람이 적는 정보 */
export type StripInfo = {
  id: string
  name: string
  kind: string
  grp: string
  place: string
  protected: boolean
  memo: string
}

/** 관리자가 적는 우리 교회만의 것. AI 가 답할 때마다 읽는다 */
export type Church = {
  /** 장비 목록: 모델, 전원이 있는 곳, 표시등의 뜻 */
  gear: string
  /** 증상 사전: 이런 말이 나오면 이렇게 */
  symptoms: { say: string; todo: string }[]
}
export const GEAR_MAX = 2000
export const CHURCH_SYMPTOMS_MAX = 30
export const SAY_MAX = 100
export const TODO_MAX = 300

/** 지금 레벨(dBFS) */
export type MeterFrame = { ch: number[]; bus: number[]; mtx: number[]; main: number[] }
export type MeterSummary = { peak: number; average: number; clips: number; noSignal: boolean }
export type Alert = { kind: 'feedback' | 'clip' | 'broadcast'; ch?: number; text: string }

/** 채널 점검이 찾는 것과, 카드 없이도 사람이 직접 할 수 있는 일 */
export const ISSUES = {
  howl: {
    name: '삐 소리(하울링) 조짐',
    todo: '마이크가 스피커나 모니터를 향하지 않게 하고, 그 음만 좁게 줄입니다.',
  },
  rumble: {
    name: '낮게 웅웅거림',
    todo: '저음 잘라내기(하이패스 필터)를 켭니다. 마이크를 잡는 소리, 바람, 발소리가 흔한 원인입니다.',
  },
  mud: {
    name: '먹먹하고 웅얼거림',
    todo: '마이크를 입에서 조금 떼어 보고, 그 음을 조금 줄입니다.',
  },
  dull: {
    name: '또렷하지 않고 묻힘',
    todo: '마이크를 입 쪽으로 똑바로 향하게 하고, 말이 또렷해지는 음을 조금 올립니다.',
  },
  hiss: {
    name: 'ㅅ·ㅊ 소리가 셈(치찰음)',
    todo: '마이크를 입에서 살짝 비껴 보고, 그 음을 조금 줄입니다.',
  },
}
export type Issue = { what: keyof typeof ISSUES; hz: number }
/** problem 은 듣지 못한 이유 */
export type SweepResult = {
  ch: number
  at: number
  issues: Issue[]
  problem?: string
  /** 들은 뒤에 음색이나 저음 잘라내기가 바뀌었다 */
  stale?: boolean
}
/** 채널 점검: 믹서의 분석기(RTA)로 목소리 마이크를 하나씩 듣는다 */
export type Sweep = {
  on: boolean
  /** 누른 사람 */
  by: string
  /** 지금 듣는 채널. 분석기를 준비하거나 되돌리는 동안에는 없다 */
  ch?: number
  /** 이번에 들을 채널들 */
  chs: number[]
  results: SweepResult[]
  /** 다 듣지 못하고 끝난 이유나, 분석기를 되돌리지 못했다는 안내 */
  end: string
}

/** 화면이 부르는 서버 기능 */
export type Api = {
  connect: (host: string) => void
  search: () => MixerInfo[]
  change: (items: ChangeItem[], confirmed?: boolean) => ChangeResult
  undo: (id: number, confirmed?: boolean) => ChangeResult
  undoDiff: (id: number) => DiffItem[]
  history: () => LogEntry[]
  snapshots: () => Snapshot[]
  takeSnapshot: (name: string) => void
  diff: (snapshotId: number) => DiffItem[]
  /** seen: 미리 본 목록. 그사이 달라졌으면 바꾸지 않는다 */
  restore: (snapshotId: number, seen?: DiffItem[]) => ChangeResult
  /** 예배 전 점검. 믹서 값을 읽기만 한다. slot 은 견줄 예배(slotId), 빈 글이면 공통 기준, 없으면 지금에 맞게 고른다 */
  precheck: (slot?: string) => Precheck
  /** 준비 체크리스트의 항목을 체크하거나 푼다 */
  check: (id: string, on: boolean) => void
  /** 특이사항이나 「다음 사람에게」를 고쳐 적는다. 빈 글이면 지운다 */
  saveNote: (kind: keyof Notes, text: string) => void
  /** 지금 상태를 예배 전 점검의 기준으로 저장한다. slot 이 없거나 빈 글이면 공통 기준 */
  saveBase: (slot?: string) => void
  /** 믹서에 저장된 씬 */
  scenes: () => SceneInfo[]
  runScene: (act: SceneAct, confirmed?: boolean) => ChangeResult
  /** 이 예배(slotId)에 부를 씬을 정한다. null 이면 푼다 */
  setSlotScene: (slot: string, scene: number | null) => void
  /** 채널 점검을 시작한다. chs 가 없으면 지금 소리가 나는 목소리 마이크 모두 */
  startSweep: (chs?: number[]) => void
  stopSweep: () => void
  /** 채널 점검에서 찾은 것 하나를 제안 카드로 만들어 대화에 띄운다 */
  sweepCard: (ch: number, what: Issue['what']) => void
  presets: () => Preset[]
  /** 같은 이름이 있으면 덮어쓴다 */
  savePreset: (name: string, scope: Scope) => void
  deletePreset: (id: number) => void
  presetDiff: (id: number) => DiffItem[]
  loadPreset: (id: number, seen?: DiffItem[]) => ChangeResult
  setService: (on: boolean) => void
  /** 곧 꺼질 예배 모드를 15분 늦춘다 */
  extendService: () => void
  setViewOnly: (on: boolean) => void
  /** 로그 수집을 켜고 끈다. 이음길과 빛길도 함께 바뀌고, 몇 초 뒤에 반영된다 */
  setRecording: (on: boolean) => void
  /** 가상 믹서로 바꾸거나 실제로 돌아온다. 곧 서버가 다시 열린다 */
  setDemo: (on: boolean) => void
  setScene: (scene: Scene) => void
  /** 씬 파일 내용으로 가상 믹서를 채운다. 파일에 없던 줄 수를 돌려준다 */
  loadScene: (text: string) => number
  /** 개발자에게 줄 기록 파일(JSON) */
  exportLog: () => string
  /** 화면에서 난 오류를 기록에 남긴다 */
  logError: (text: string) => void
  saveSlots: (slots: Slot[]) => void
  handover: () => Handover | null
  /** ai 면 저장된 요약을 AI 가 다시 쓰고, 아니면 오늘 변경을 새로 모은다 */
  makeHandover: (ai: boolean) => Handover
  /** AI 없이 진단. target 은 되묻기에서 고른 소리 */
  diagnose: (quick: QuickPick, target?: string) => void
  saveStrip: (info: StripInfo) => void
  saveLimits: (limits: Limits) => void
  saveChurch: (church: Church) => void
  exportAll: () => string
  importAll: (json: string) => void
  /** 키는 저장만 하고 다시 내주지 않는다. 빈 글이면 지운다 */
  saveAiKey: (provider: Provider, key: string) => void
  saveAi: (settings: AiSettings) => void
  aiModels: (provider: Provider) => string[]
  /** 연결 시험: 걸린 시간(초) */
  testAi: (slot: AiSlot) => number
  /** 질문. 답은 chat 메시지로 온다 */
  ask: (text: string, precise: boolean) => void
  stopAi: () => void
  newChat: () => void
  applyProposal: (
    chatId: number,
    option: number,
    half: boolean,
    confirmed?: boolean,
  ) => ChangeResult
  rejectProposal: (chatId: number) => void
  /** 적용한 뒤 사람이 알려 준 결과 */
  saveOutcome: (chatId: number, outcome: Outcome) => void
  /** 원격 기기가 처음 들어올 때. 다음부터는 받은 token 으로 resume */
  login: (name: string, pin: string) => string
  resume: (token: string) => boolean
  logout: () => void
  report: (text: string, quick?: QuickPick) => void
  closeReport: (id: number) => void
  /** 급할 때 연락할 곳. 빈 글이면 지운다 */
  saveContact: (text: string) => void
  setRemote: (on: boolean) => void
  /** 빈 글이면 그 역할의 접속을 막는다 */
  savePin: (role: Role, pin: string) => void
  /** 이 PC 의 주소가 바뀌었을 수 있으니 접속 주소를 다시 보내 달라고 한다 */
  tellRemote: () => void
  kick: (deviceId: number) => void
  /** 인터넷으로 개발자에게 화면을 보여 준다. 링크는 support 메시지로 온다 */
  startSupport: (problem: string, names: boolean) => void
  stopSupport: () => void
  /** 원격 지원이 대화에 글을 남긴다 */
  say: (text: string) => void
  /** 새 버전이 있으면 true */
  checkUpdate: () => boolean
  downloadUpdate: () => void
}

export type Provider = 'claude' | 'gemini' | 'openai'
export const PROVIDERS: Record<Provider, string> = {
  claude: 'Claude (Anthropic)',
  gemini: 'Gemini (Google)',
  openai: 'ChatGPT (OpenAI)',
}
/** 요금은 100만 토큰마다 USD [보낸 글, 받은 글] */
export type AiSlot = { provider: Provider; model: string; price: [number, number] }
/** 요금이 0 이면 무료로 본다 */
export const isFree = (s: AiSlot) => s.price.every((p) => p === 0)
export const BACKUPS_MAX = 3
export type AiSettings = {
  fast: AiSlot | null
  precise: AiSlot | null
  /** 위 모델이 한도나 장애로 답하지 못할 때 차례로 물어볼 모델 */
  backups: AiSlot[]
  /** 한 달 한도 USD. 넘으면 AI 를 부르지 않는다 */
  monthlyLimit: number
  /** 채널 이름·메모·바꾼 사람을 AI 회사에 보내지 않는다 */
  hideNames: boolean
  /** 예배당·찬양팀 특징처럼 AI 가 늘 알아야 할 것. 사람이 적는다 */
  note: string
}

/** more: 나아졌지만 모자라서 되돌리지 않고 한 번 더 찾음 */
export type Outcome = 'better' | 'more' | 'same' | 'worse'
export type ProposalOption = {
  title: string
  reason: string
  effect: string
  items: { address: string; from: Value; to: Value }[]
  /** 적용할 때 한 번 더 확인하는 제안 */
  caution: boolean
  canHalve: boolean
  /** 다른 채널의 설정을 그대로 베끼는 카드 */
  copy?: true
  /** 씬을 부르거나 저장하는 카드. items 는 비어 있다 */
  scene?: SceneAct
}
/** expired: 카드가 뜬 뒤 같은 값이 다른 곳에서 바뀌어 다시 물어봐야 함 */
export type Proposal = {
  options: ProposalOption[]
  status: 'open' | 'applied' | 'half' | 'rejected' | 'expired'
  /** 고른 선택지, 누른 사람, 변경 이력 번호 */
  chosen?: number
  by?: string
  log?: number
  outcome?: Outcome
  /** 적용하고 몇 초 뒤 다시 잰 소리. bad 면 새 문제가 보인다 */
  check?: { text: string; bad: boolean }
}
export type ChatItem = {
  id: number
  at: number
  /** 질문한 사람. AI 와 안내에는 없다 */
  who?: string
  role: 'user' | 'ai' | 'note'
  text: string
  choices?: string[]
  proposal?: Proposal
  /** 답한 AI 모델 */
  model?: string
  /** AI 없이 진단한 답. say 는 AI 에게 이어서 물을 글, target 은 되묻기에서 고른 소리, targets 는 되묻기 버튼 */
  rule?: {
    quick: QuickPick
    say: string
    target?: string
    targets?: { id: string; label: string }[]
  }
  /** 다른 모델로 다시 물어볼 수 있을 때 */
  retry?: { text: string; precise: boolean }
}
/** step: 답을 기다리는 동안 지금 무엇을 하는지 */
export type Chat = { items: ChatItem[]; busy: boolean; step?: string; spent: number }
/** 로그 수집(상세 기록)의 상태 */
export const RECORDING = { on: '기록 중', off: '꺼짐', fail: '쓰지 못함' }
export type Shared = {
  /** 예배 모드 */
  service: boolean
  /** 예배 모드가 곧(5분 안에) 저절로 꺼진다 */
  ending: boolean
  /** 보기만: 누구도 이 프로그램으로 믹서를 바꿀 수 없다 */
  viewOnly: boolean
  /** 로그 수집 */
  record: keyof typeof RECORDING
  /** 원격 지원 중: 개발자가 인터넷으로 볼 수 있다 */
  support: boolean
  /** 데모 모드면 흉내 내는 상황, 아니면 null */
  demo: Scene | null
  slots: Slot[]
  strips: StripInfo[]
  limits: Limits
  church: Church
  ai: AiSettings
  /** 키를 넣어 둔 회사 */
  aiKeys: Provider[]
  /** 오늘 준비 체크리스트에서 체크한 항목. 날이 바뀌면 비운다 */
  checks: Checks
  /** 오늘 적은 특이사항과 「다음 사람에게」. 체크와 함께 비운다 */
  notes: Notes
  /** 오늘 말고 가장 최근에 남긴 「다음 사람에게」 */
  lastNext: LastNext | null
  /** 관리자 연락처. 신고자와 원격 지원에는 비워서 보낸다 */
  contact: string
}

/** 서버 → 화면 */
export type ServerMessage =
  | { t: 'state'; status: MixerStatus | null; values: Values }
  | { t: 'delta'; status?: MixerStatus; values?: Values }
  | { t: 'shared'; shared: Shared }
  | { t: 'meters'; meters: MeterFrame }
  | { t: 'alerts'; alerts: Alert[] }
  | { t: 'sweep'; sweep: Sweep }
  | { t: 'log'; entry: LogEntry }
  | { t: 'chat'; chat: Chat }
  /** 로그인이 되어 화면을 쓸 수 있음 / PIN 이 필요함 */
  | { t: 'me'; me: Me; version: string }
  | { t: 'login'; version: string }
  /** 다른 기기가 이 값을 움직이는 중. name 이 비면 놓은 것 */
  | { t: 'held'; address: string; name: string }
  | { t: 'reports'; reports: Report[] }
  /** 신고한 기기에만: 방송실에서 확인한 마지막 신고. 새로 알리면 비운다 */
  | { t: 'noted'; noted: Noted | null }
  | { t: 'remote'; remote: RemoteState }
  | { t: 'update'; update: UpdateState | null }
  /** 방송실 PC 에만 보낸다 */
  | { t: 'support'; support: SupportState | null }
  /** 1초마다 보내는 살아 있음 신호. 번호는 1씩 커진다 */
  | { t: 'beat'; n: number }
  | { t: 'reply'; id: number; value?: unknown; error?: string }
/** 화면 → 서버 */
export type ClientMessage = {
  id: number
  name: keyof Api
  args: unknown[]
  /** 보낼 때 마지막으로 받은 살아 있음 신호의 번호. 기기마다 시계가 달라 시각 대신 쓴다 */
  beat?: number
}

/** 다른 기기가 움직이는 값을 잠가 두는 시간 */
export const HOLD_MS = 2000

export const two = (n: number) => String(n).padStart(2, '0')
export const chan = (n: number) => `/ch/${two(n)}`

const BLOCKS = ['1-8', '9-16', '17-24', '25-32']

/** 채널에 물린 실제 마이크 입력(헤드앰프 0–127). 본체 0–31, AES50 A 32–79, AES50 B 80–127. 없으면 undefined */
export function headampOf(values: Values, ch: number): number | undefined {
  const source = values[`${chan(ch)}/config/source`]
  if (typeof source !== 'number' || source < 1 || source > 32) return
  const bank = values['/config/routing/routswitch'] === 'PLAY' ? 'PLAY' : 'IN'
  const block = values[`/config/routing/${bank}/${BLOCKS[Math.floor((source - 1) / 8)]}`]
  const m = String(block).match(/^(AN|A|B|UIN)(\d+)-/)
  if (!m) return
  const slot = Number(m[2]) - 1 + ((source - 1) % 8)
  if (m[1] !== 'UIN') return { AN: 0, A: 32, B: 80 }[m[1] as 'AN' | 'A' | 'B'] + slot
  // 사용자 지정 라우팅: 1–128 이 헤드앰프 0–127, 0 은 꺼짐, 그 위는 카드·AUX
  const user = values[`/config/userrout/in/${two(slot + 1)}`]
  return typeof user === 'number' && user >= 1 && user <= 128 ? user - 1 : undefined
}
/** 케이블을 찾아갈 때 볼 구멍: 채널이 꽂힌 입력과, 버스·메인이 나가는 출력. 모르면 빈 글 */
export function socketsOf(values: Values, id: string): string {
  const [kind, n] = [id.split('/')[0], Number(id.split('/')[1])]
  if (kind === 'ch') {
    const h = headampOf(values, n)
    if (h === undefined) return ''
    if (h < 32) return `본체 입력 ${h + 1}`
    return h < 80 ? `무대 박스(AES50 A) 입력 ${h - 31}` : `무대 박스(AES50 B) 입력 ${h - 79}`
  }
  // 출력에 고른 번호: 1·2 메인 L·R, 4–19 버스, 20–25 매트릭스
  const srcs = { main: [1, 2], bus: [n + 3], mtx: [n + 19] }[kind] ?? []
  // shortcut: X32 Compact 뒷면 기준이라 출력 9–16 은 빼고, 출력 묶음을 다른 것으로 돌린 라우팅은 보지 않는다. 다른 모델을 쓰면 넓힌다
  const found = (['main', 'aux'] as const).flatMap((where) =>
    Array.from({ length: where === 'main' ? 8 : 6 }, (_, i) => i + 1)
      .filter((o) => srcs.includes(Number(values[`/outputs/${where}/${two(o)}/src`])))
      .map((o) => `${where === 'aux' ? 'AUX ' : ''}출력 ${o}`),
  )
  return found.join('·')
}
/** 이 헤드앰프를 쓰는 채널 번호들 */
export const headampUsers = (values: Values, n: number) =>
  Array.from({ length: 32 }, (_, i) => i + 1).filter((c) => headampOf(values, c) === n)
export const headamp = (n: number) => `/headamp/${String(n).padStart(3, '0')}`

/** 스테레오로 짝지은 버스의 다른 쪽(bus/11 ↔ bus/12). 짝짓지 않았으면 undefined */
export function busPair(values: Values, id: string): string | undefined {
  const n = Number(id.match(/^bus\/(\d\d)$/)?.[1])
  if (!n) return
  const left = n % 2 ? n : n - 1
  if (values[`/config/buslink/${left}-${left + 1}`] !== true) return
  return `bus/${two(n === left ? left + 1 : left)}`
}

const bit = (bits: Value | undefined, n: number) => ((bits as number) >> (n - 1)) & 1
/** 이 DCA 나 뮤트 그룹에 묶인 채널 */
export const membersOf = (values: Values, what: 'dca' | 'mute', n: number) =>
  Array.from({ length: 32 }, (_, i) => `ch/${two(i + 1)}`).filter((id) =>
    bit(values[`/${id}/grp/${what}`], n),
  )

/** 채널이 소리 나지 않는 이유. 채널 자체 뮤트 말고도 DCA 와 뮤트 그룹이 끌 수 있다 */
export function mutedBy(values: Values, ch: number): string[] {
  const at = chan(ch)
  const out: string[] = []
  if (values[`${at}/mix/on`] === false) out.push('채널 뮤트')
  for (let d = 1; d <= 8; d++)
    if (bit(values[`${at}/grp/dca`], d) && values[`/dca/${d}/on`] === false)
      out.push(`DCA ${d} 뮤트`)
  for (let g = 1; g <= 6; g++)
    if (bit(values[`${at}/grp/mute`], g) && values[`/config/mute/${g}`] === true)
      out.push(`뮤트 그룹 ${g}`)
  return out
}
