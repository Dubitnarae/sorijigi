/** 다른 탭에 다녀와도 초안이 남으므로, 버리는 길도 있어야 한다 */
export function Discard({ onClick }: { onClick: () => void }) {
  return (
    <>
      <button type="button" onClick={onClick}>
        고친 것 버리기
      </button>
      <span className="warn">아직 저장하지 않았습니다</span>
    </>
  )
}
