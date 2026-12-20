import { createRoot } from 'react-dom/client'
import { version } from '../../../package.json'
import './style.css'

createRoot(document.getElementById('root')!).render(
  <main>
    <h1>소리지기</h1>
    <p>믹서 연결은 다음 단계에서 들어갑니다.</p>
    <footer>버전 {version} · 개발 KIM YEONGDO</footer>
  </main>,
)
