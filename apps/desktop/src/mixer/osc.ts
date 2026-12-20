// OSC 1.0 메시지 만들기·읽기. X32 가 쓰는 s·i·f·b 만 다룬다.

export type OscArg = { t: 's'; v: string } | { t: 'i' | 'f'; v: number } | { t: 'b'; v: Buffer }
export type OscMessage = { address: string; args: (string | number | Buffer)[] }

const pad4 = (n: number) => (n + 3) & ~3

function str(s: string) {
  const b = Buffer.alloc(pad4(Buffer.byteLength(s) + 1)) // 끝에 0 을 하나 이상
  b.write(s)
  return b
}

export function encode(address: string, args: OscArg[] = []): Buffer {
  const parts = [str(address), str(',' + args.map((a) => a.t).join(''))]
  for (const a of args) {
    if (a.t === 's') parts.push(str(a.v))
    else if (a.t === 'b') {
      const b = Buffer.alloc(4 + pad4(a.v.length))
      b.writeInt32BE(a.v.length)
      a.v.copy(b, 4)
      parts.push(b)
    } else {
      const b = Buffer.alloc(4)
      if (a.t === 'i') b.writeInt32BE(a.v)
      else b.writeFloatBE(a.v)
      parts.push(b)
    }
  }
  return Buffer.concat(parts)
}

/** 형식이 깨졌으면 오류를 던진다. 네트워크에서 받은 쪽은 반드시 잡아야 한다. */
export function decode(buf: Buffer): OscMessage {
  let at = 0
  const readStr = () => {
    const end = buf.indexOf(0, at)
    if (end < 0) throw new Error('OSC 글자 끝이 없음')
    const s = buf.toString('utf8', at, end)
    at = pad4(end + 1)
    return s
  }
  const address = readStr()
  const tags = at < buf.length ? readStr() : ','
  const args: OscMessage['args'] = []
  for (const t of tags.slice(1)) {
    if (t === 's') args.push(readStr())
    else if (t === 'i') {
      args.push(buf.readInt32BE(at))
      at += 4
    } else if (t === 'f') {
      args.push(buf.readFloatBE(at))
      at += 4
    } else if (t === 'b') {
      const n = buf.readInt32BE(at)
      at += 4
      if (n < 0 || at + n > buf.length) throw new Error('OSC 묶음 길이가 맞지 않음')
      args.push(buf.subarray(at, at + n))
      at += pad4(n)
    } else throw new Error(`모르는 OSC 형식 ${t}`)
  }
  return { address, args }
}
