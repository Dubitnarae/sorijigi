// 세 회사의 HTTP 형식을 흉내 내는 가짜 AI 서버. brain 이 무엇을 답할지 정한다.
import { once } from 'node:events'
import { createServer, type IncomingMessage } from 'node:http'

export type Say = {
  text?: string
  calls?: { name: string; input: unknown }[]
  status?: number
  refuse?: boolean
  hang?: boolean
}
type Seen = { path: string; key: string; body: any; results: string[]; seconds: number }

async function readBody(req: IncomingMessage) {
  let s = ''
  for await (const part of req) s += part
  return s ? JSON.parse(s) : undefined
}

export async function startFakeAi(brain: (turn: number, seen: Seen) => Say) {
  const requests: Seen[] = []
  const http = createServer(async (req, res) => {
    const path = new URL(req.url!, 'http://x').pathname
    const body = await readBody(req)
    const h = req.headers
    const key = String(h['x-api-key'] ?? h['x-goog-api-key'] ?? h.authorization ?? '')
    const send = (value: unknown, status = 200) =>
      res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(value))

    if (path === '/v1/models' && h['anthropic-version'])
      return send({ data: [{ type: 'model', id: 'claude-x' }], has_more: false })
    if (path === '/models')
      return send({
        object: 'list',
        data: [{ id: 'gpt-x' }, { id: 'gpt-x-audio' }, { id: 'dall-e' }],
      })
    if (/^\/v1\w*\/models$/.test(path))
      return send({
        models: [
          { name: 'models/gemini-x', supportedGenerationMethods: ['generateContent'] },
          { name: 'models/embed', supportedGenerationMethods: ['embedContent'] },
        ],
      })

    // 직전에 보낸 도구 결과만 골라낸다
    const results: string[] =
      path === '/v1/messages'
        ? [body.messages.at(-1).content]
            .flat()
            .flatMap((b: any) => (b.type === 'tool_result' ? [b.content] : []))
        : path === '/responses'
          ? body.input.flatMap((i: any) => (i.type === 'function_call_output' ? [i.output] : []))
          : body.contents
              .at(-1)
              .parts.flatMap((p: any) =>
                p.functionResponse
                  ? [p.functionResponse.response.output ?? p.functionResponse.response.error]
                  : [],
              )
    const seen = { path, key, body, results, seconds: Number(h['x-stainless-timeout']) }
    requests.push(seen)
    const say = brain(requests.length, seen)
    if (say.hang) return
    if (say.status) return send({ error: { type: 'error', message: '가짜 오류' } }, say.status)
    const calls = say.calls ?? []
    if (path === '/v1/messages')
      send({
        id: 'm',
        type: 'message',
        role: 'assistant',
        model: body.model,
        content: [
          { type: 'thinking', thinking: '', signature: 'sig' },
          ...(say.text ? [{ type: 'text', text: say.text }] : []),
          ...calls.map((c, i) => ({ type: 'tool_use', id: `t${requests.length}${i}`, ...c })),
        ],
        stop_reason: say.refuse ? 'refusal' : calls.length ? 'tool_use' : 'end_turn',
        usage: { input_tokens: 1000, output_tokens: 100 },
      })
    else if (path === '/responses')
      send({
        id: `r${requests.length}`,
        object: 'response',
        status: 'completed',
        output: [
          ...(say.text || say.refuse
            ? [
                {
                  type: 'message',
                  role: 'assistant',
                  content: [
                    say.refuse
                      ? { type: 'refusal', refusal: 'no' }
                      : { type: 'output_text', text: say.text, annotations: [] },
                  ],
                },
              ]
            : []),
          ...calls.map((c, i) => ({
            type: 'function_call',
            call_id: `t${requests.length}${i}`,
            name: c.name,
            arguments: JSON.stringify(c.input),
          })),
        ],
        usage: { input_tokens: 1000, output_tokens: 100, total_tokens: 1100 },
      })
    else
      send({
        ...(say.refuse && { promptFeedback: { blockReason: 'SAFETY' } }),
        candidates: say.refuse
          ? []
          : [
              {
                finishReason: 'STOP',
                content: {
                  role: 'model',
                  parts: [
                    ...(say.text ? [{ text: say.text }] : []),
                    ...calls.map((c) => ({
                      functionCall: { name: c.name, args: c.input },
                      thoughtSignature: 'c2ln',
                    })),
                  ],
                },
              },
            ],
        usageMetadata: { promptTokenCount: 1000, candidatesTokenCount: 60, thoughtsTokenCount: 40 },
      })
  })
  http.listen(0, '127.0.0.1')
  await once(http, 'listening')
  return {
    url: `http://127.0.0.1:${(http.address() as { port: number }).port}`,
    requests,
    close() {
      http.closeAllConnections()
      http.close()
    },
  }
}
