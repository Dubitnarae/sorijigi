// npm run sim [-- 포트 시나리오]
import { startSim, type Scene } from './sim.ts'

const sim = await startSim(Number(process.argv[2] ?? 10023))
sim.scene = (process.argv[3] as Scene) ?? 'normal'
console.log(`가상 믹서(${sim.scene}) 준비: 127.0.0.1 UDP ${sim.port} (끄기: Ctrl+C)`)
