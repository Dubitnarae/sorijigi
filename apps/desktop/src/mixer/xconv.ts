// X32 의 OSC 값(0.0–1.0)과 실제 단위 사이 변환. 다른 곳에서 직접 계산하지 않는다.
// 믹서는 값을 정해진 눈금으로 반올림하므로 toOsc 도 같은 눈금에 맞춘다.

function snap(f: number, steps: number) {
  if (Number.isNaN(f)) throw new RangeError('숫자가 아닌 값')
  return Math.round(Math.min(1, Math.max(0, f)) * (steps - 1)) / (steps - 1)
}

export function faderToDb(f: number): number {
  if (f >= 0.5) return 40 * f - 30
  if (f >= 0.25) return 80 * f - 50
  if (f >= 0.0625) return 160 * f - 70
  return f > 0 ? 480 * f - 90 : -Infinity
}

/** 채널 페이더는 1024눈금, 센드는 161눈금 */
export function dbToFader(db: number, steps = 1024): number {
  const f =
    db >= -10
      ? (db + 30) / 40
      : db >= -30
        ? (db + 50) / 80
        : db >= -60
          ? (db + 70) / 160
          : (db + 90) / 480
  return snap(f, steps)
}

// 주소 이름은 mix/on 이라 뮤트와 반대다
export const onToMuted = (on: number) => on === 0
export const mutedToOn = (muted: boolean) => (muted ? 0 : 1)

const linear = (lo: number, hi: number, steps: number) => ({
  fromOsc: (f: number) => lo + (hi - lo) * f,
  toOsc: (v: number) => snap((v - lo) / (hi - lo), steps),
})
const log = (lo: number, hi: number, steps: number) => ({
  fromOsc: (f: number) => lo * (hi / lo) ** f,
  // 0 이하는 로그를 낼 수 없어 아주 작은 값으로 본다
  toOsc: (v: number) => snap(Math.log(Math.max(v, 1e-9) / lo) / Math.log(hi / lo), steps),
})

export const eqFreq = log(20, 20000, 201)
export const eqQ = log(10, 0.3, 72) // 0 이 좁은 쪽(10), 1 이 넓은 쪽(0.3)
export const hpfFreq = log(20, 400, 101)
export const eqGain = linear(-15, 15, 121)
export const trim = linear(-18, 18, 145)
export const headampGain = linear(-12, 60, 145)
export const pan = linear(-100, 100, 101)
export const gateThr = linear(-80, 0, 161)
export const gateRange = linear(3, 60, 58)
export const dynThr = linear(-60, 0, 121)
export const knee = linear(0, 5, 6)
export const makeup = linear(0, 24, 49)
// 게이트와 컴프레서가 같이 쓰는 시간(ms)
export const attack = linear(0, 120, 121)
export const hold = log(0.02, 2000, 101)
export const release = log(5, 4000, 101)
