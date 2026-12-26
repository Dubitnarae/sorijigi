import { EventEmitter } from 'node:events'
import { expect, test, vi } from 'vitest'
import { askBeforeClose } from '../apps/desktop/src/close.ts'

const setup = (why: string) => {
  const win = Object.assign(new EventEmitter(), {
    close: vi.fn(() => {
      const e = { preventDefault: vi.fn() }
      win.emit('close', e)
      return e.preventDefault.mock.calls.length === 0
    }),
  })
  const answer = { yes: false }
  const ask = vi.fn(async () => answer.yes)
  askBeforeClose(win, () => why, ask)
  return { win, ask, answer }
}
const settle = () => new Promise((r) => setTimeout(r, 0))

test('예배 중이면 닫기 전에 묻고, 끈다고 하면 닫는다', async () => {
  const { win, ask, answer } = setup('예배 중입니다.')
  expect(win.close()).toBe(false)
  expect(win.close()).toBe(false) // 묻는 중에 또 눌러도 창은 하나만
  expect(ask).toHaveBeenCalledTimes(1)
  await settle()
  answer.yes = true
  expect(win.close()).toBe(false)
  await settle()
  expect(ask).toHaveBeenCalledTimes(2)
  expect(win.close).toHaveLastReturnedWith(true)
})

test('위험하지 않거나 Windows 가 꺼지는 중이면 묻지 않는다', () => {
  const calm = setup('')
  expect(calm.win.close()).toBe(true)
  const off = setup('예배 중입니다.')
  off.win.emit('query-session-end')
  expect(off.win.close()).toBe(true)
  expect(off.ask).not.toHaveBeenCalled()
})
