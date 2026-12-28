# 소리지기(sorijigi) 작업 규칙

- 화면 이름: 소리지기 / 저장소: Dubitnarae/sorijigi / 앱 ID: com.dubitnarae.sorijigi

## 절대 규칙

- 믹서 쓰기는 engine의 ChangeEngine만 한다. mixer의 쓰기 함수를 다른 곳에서 부르지 않는다.
- AI 도구에는 읽기·제안 도구만 둔다. 믹서 값을 바꾸는 도구를 만들지 않는다.
- OSC 값 변환은 mixer/xconv만 쓴다.
- 메인 LR, 팬텀 전원, 라우팅은 AI 제안 대상에서 뺀다. 씬 부르기·저장은 카드로 제안할 수 있지만 사람이 눌러야 되고, 부르기는 확인창을 거치며 예배 모드에서는 막는다. AI 카드의 저장은 빈 칸에만 한다(2026-12-28 사용자 결정).
- 실제 믹서 연결 코드는 가상 믹서 테스트를 통과한 뒤에만 실행한다.

## 작업 방식

- docs/PLAN.md의 Phase 순서를 따른다.
- 새 Phase를 시작하면 작업 목록과 테스트 계획을 짧게 알리고, 확인을 기다리지 않고 이어서 진행한다(2026-12-20 사용자 결정).
- 완료 기준을 테스트로 먼저 만들고 구현한다.
- 화면 문구는 한국어 일상어로 쓰고, 음향 용어는 괄호로 병기한다.
- API 키, DB 파일, 로그는 커밋하지 않는다.

## 원격 지원

- 사용자가 trycloudflare.com 링크를 주면 docs/SUPPORT.md 「Claude」대로 읽고 함께 진단한다. 제안 카드는 사용자에게 먼저 말하고 동의를 받은 뒤 보낸다.

## 명령

- npm run dev: 앱 실행
- npm run sim: 가상 믹서 실행
- npm test: 전체 테스트
- npm run eval -- claude 모델이름: AI 평가 44문장(환경 변수 SORIJIGI_AI_KEY, 실제 요금이 나감)
- npm run sorigil: 준비 체크리스트, 문제 해결 안내, EQ 지도를 옆 폴더 소리길에서 다시 가져오기(글은 소리길에서만 고친다)
- npm run dist: 설치 파일 만들기(dist/, 끝에 깨짐 검사)

## 릴리스

1. package.json 버전을 올리고 npm run dist. 깨졌다고 나오면 다시 한다.
2. 설치해 보고 dist/win-unpacked와 설치 폴더가 같은지, 앱이 켜지는지 확인한다.
3. gh release create vX.Y.Z 에 exe, exe.blockmap, latest.yml 세 개를 올린다. 설명은 앱 안에 그대로 보인다.
4. verify_release.ps1 -Repo Dubitnarae/sorijigi -Tag vX.Y.Z -Files ... 로 올라간 파일을 대조한다.
