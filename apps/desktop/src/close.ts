type Win = {
  on(name: 'close', l: (e: { preventDefault: () => void }) => void): unknown
  on(name: 'query-session-end', l: () => void): unknown
  close: () => void
}

/** 끄면 곤란한 때(why 가 글을 줌)에는 창을 닫기 전에 묻는다. Windows 가 꺼지는 것은 막지 않는다 */
export function askBeforeClose(
  win: Win,
  why: () => string,
  ask: (text: string) => Promise<boolean>,
) {
  let go = false
  let asking = false
  win.on('query-session-end', () => void (go = true))
  win.on('close', (e) => {
    const text = go ? '' : why()
    if (!text) return
    e.preventDefault()
    if (asking) return
    asking = true
    // 기다리는 창을 쓰면 묻는 동안 태블릿이 끊기므로 답은 나중에 받는다
    void ask(text).then((yes) => {
      asking = false
      go = yes
      if (yes) win.close()
    })
  })
}
