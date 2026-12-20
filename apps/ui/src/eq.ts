// EQ 곡선 계산(소리길에서 가져옴): RBJ Audio EQ Cookbook 바이쿼드의 크기 응답
export type Band = { type: string; f: number; g: number; q: number }

const RATE = 48000

function coefs({ type, f, g, q }: Band): number[] | undefined {
  const A = 10 ** (g / 40)
  const w0 = (2 * Math.PI * f) / RATE
  const cos = Math.cos(w0)
  const alpha = Math.sin(w0) / (2 * q)
  const s = 2 * Math.sqrt(A) * alpha
  switch (type) {
    case 'PEQ':
    case 'VEQ':
      return [1 + alpha * A, -2 * cos, 1 - alpha * A, 1 + alpha / A, -2 * cos, 1 - alpha / A]
    case 'LShv':
      return [
        A * (A + 1 - (A - 1) * cos + s),
        2 * A * (A - 1 - (A + 1) * cos),
        A * (A + 1 - (A - 1) * cos - s),
        A + 1 + (A - 1) * cos + s,
        -2 * (A - 1 + (A + 1) * cos),
        A + 1 + (A - 1) * cos - s,
      ]
    case 'HShv':
      return [
        A * (A + 1 + (A - 1) * cos + s),
        -2 * A * (A - 1 + (A + 1) * cos),
        A * (A + 1 + (A - 1) * cos - s),
        A + 1 - (A - 1) * cos + s,
        2 * (A - 1 - (A + 1) * cos),
        A + 1 - (A - 1) * cos - s,
      ]
    case 'LCut':
      return [(1 + cos) / 2, -(1 + cos), (1 + cos) / 2, 1 + alpha, -2 * cos, 1 - alpha]
    case 'HCut':
      return [(1 - cos) / 2, 1 - cos, (1 - cos) / 2, 1 + alpha, -2 * cos, 1 - alpha]
  }
}

/** 밴드 하나가 f(Hz)에서 올리거나 내리는 dB. 모르는 모양은 0 */
export function responseDb(band: Band, f: number): number {
  const c = coefs(band)
  if (!c) return 0
  const w = (2 * Math.PI * f) / RATE
  const size = (a: number, b: number, d: number) =>
    (a + b * Math.cos(w) + d * Math.cos(2 * w)) ** 2 + (b * Math.sin(w) + d * Math.sin(2 * w)) ** 2
  return 10 * Math.log10(size(c[0], c[1], c[2]) / size(c[3], c[4], c[5]))
}
