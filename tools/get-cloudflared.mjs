// 원격 지원에 쓰는 cloudflared 를 vendor/ 에 받는다. 정해 둔 버전과 해시가 아니면 쓰지 않는다.
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'

const VERSION = '2026.12.2'
const SHA256 = '6957105acaf646bd45a85f651057bde93738a7124dc41d6324f8abfe530a7264'
const FILE = 'vendor/cloudflared.exe'
const LICENSE = 'vendor/cloudflared-LICENSE.txt'

const good = (buf) => createHash('sha256').update(buf).digest('hex') === SHA256
const get = async (url) => {
  const r = await fetch(url)
  if (!r.ok) throw new Error(`${r.status} ${url}`)
  return Buffer.from(await r.arrayBuffer())
}
mkdirSync('vendor', { recursive: true })
if (!existsSync(LICENSE))
  writeFileSync(
    LICENSE,
    await get(`https://raw.githubusercontent.com/cloudflare/cloudflared/${VERSION}/LICENSE`),
  )
if (!existsSync(FILE) || !good(readFileSync(FILE))) {
  const buf = await get(
    `https://github.com/cloudflare/cloudflared/releases/download/${VERSION}/cloudflared-windows-amd64.exe`,
  )
  if (!good(buf)) throw new Error('cloudflared 해시가 다릅니다. 다시 받아 주세요.')
  writeFileSync(FILE, buf)
}
console.log(`cloudflared ${VERSION} 준비됨`)
