// 준비 체크리스트와 문제 해결 안내, EQ 지도(AI 가 읽음)를 소리길(옆 폴더)의 content/ 에서 가져온다. 글은 소리길에서만 고친다.
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const SORIGIL = new URL('../../sorigil/', import.meta.url)
const OUT = new URL('../packages/shared/sorigil.json', import.meta.url)

export const hasSorigil = existsSync(new URL('node_modules/js-yaml', SORIGIL))
export function build() {
  // YAML 을 읽는 도구는 소리길의 것을 쓴다
  const { load } = createRequire(new URL('package.json', SORIGIL))('js-yaml')
  const read = (name: string) =>
    load(readFileSync(new URL(`content/${name}.yaml`, SORIGIL), 'utf8'))
  return {
    checklist: read('checklists/sunday-before'),
    troubles: ['howling', 'no-sound', 'wireless-drop'].map((id) => read(`troubles/${id}`)),
    leader: read('site').leader.message,
    eq: read('eqmap'),
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (!hasSorigil) throw new Error('옆 폴더에 소리길이 없거나 npm install 을 하지 않았습니다.')
  writeFileSync(OUT, JSON.stringify(build(), null, 2) + '\n')
  console.log('소리길의 글을 packages/shared/sorigil.json 에 담았습니다.')
}
