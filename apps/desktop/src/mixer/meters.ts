// X32 미터 묶음 해석. 안쪽은 리틀 엔디언이고 앞 4바이트가 개수다.
// 번호와 순서는 Maillot 문서 기준: 1 = 입력 32(뒤는 게이트·다이내믹스), 2 = 버스 16·매트릭스 6·메인 L R·모노, 15 = RTA 100칸

export const METERS = [1, 2, 15] as const
export const SILENT_DB = -90

export type Frame =
  | { kind: 'inputs'; ch: number[] }
  | { kind: 'outputs'; bus: number[]; mtx: number[]; main: number[] }
  | { kind: 'rta'; bands: number[] }

const toDb = (v: number) => (v > 0 ? Math.max(SILENT_DB, 20 * Math.log10(v)) : SILENT_DB)

/** 모르는 번호이거나 길이가 모자라면 undefined */
export function readMeters(n: number, blob: Buffer): Frame | undefined {
  if (n === 15) {
    // 정수 하나에 16비트 값 두 개, 256 이 1 dB
    if (blob.length < 4 + 200) return
    return {
      kind: 'rta',
      bands: Array.from({ length: 100 }, (_, i) => blob.readInt16LE(4 + i * 2) / 256),
    }
  }
  const take = (from: number, count: number) =>
    Array.from({ length: count }, (_, i) => toDb(blob.readFloatLE(4 + (from + i) * 4)))
  if (n === 1 && blob.length >= 4 + 32 * 4) return { kind: 'inputs', ch: take(0, 32) }
  if (n === 2 && blob.length >= 4 + 24 * 4)
    return { kind: 'outputs', bus: take(0, 16), mtx: take(16, 6), main: take(22, 2) }
}

/** 화면에는 쓰지 않는 나머지(dB). 입력은 게이트 32·컴프레서 32 가 줄이는 양, 출력은 모노의 크기와
 *  버스 16·매트릭스 6·메인·모노의 컴프레서가 줄이는 양. 짧은 묶음이면 있는 만큼만 */
export function readRest(kind: Frame['kind'], blob: Buffer): number[] {
  const [from, count] = { inputs: [32, 64], outputs: [24, 25], rta: [0, 0] }[kind]
  const has = Math.min(count, Math.floor((blob.length - 4) / 4) - from)
  return Array.from({ length: Math.max(0, has) }, (_, i) =>
    toDb(blob.readFloatLE(4 + (from + i) * 4)),
  )
}

/** RTA 칸의 가운데 주파수(20 Hz–20 kHz 를 로그로 100칸) */
export const bandHz = (i: number) => 20 * 1000 ** (i / 99)
