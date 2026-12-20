// npm run sim [-- 포트]
import { startSim } from './sim.ts'

const { port } = await startSim(Number(process.argv[2] ?? 10023))
console.log(`가상 믹서 준비: 127.0.0.1 UDP ${port} (끄기: Ctrl+C)`)
