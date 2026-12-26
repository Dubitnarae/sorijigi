// AI 회사 3곳의 어댑터. 질문 하나를 처리하는 동안만 그 회사 형식의 대화를 들고 있고,
// 질문 사이에는 글만 남기므로 도중에 회사를 바꿔도 대화가 이어진다.
// 회사 부품은 커서, 그 회사에 처음 물어볼 때 읽는다.
import type Anthropic from '@anthropic-ai/sdk'
import type { Content, Part } from '@google/genai'
import type { Provider } from '../../../../packages/shared/mixer.ts'

export type ToolSpec = { name: string; description: string; schema: Record<string, unknown> }
export type Call = { id: string; name: string; input: unknown }
export type Result = { id: string; name: string; text: string; error: boolean }
export type Reply = {
  text: string
  calls: Call[]
  /** 요금 계산용 토큰 수. 싸게 쳐 주는 캐시 몫은 줄여서 센다 */
  usage: { input: number; output: number }
  /** refused: AI 회사가 답을 막음, cut: 너무 길어 끊김 */
  stop?: 'refused' | 'cut'
}
export type Start = {
  key: string
  baseURL?: string
  model: string
  system: string
  history: { role: 'user' | 'assistant'; text: string }[]
  tools: ToolSpec[]
  signal: AbortSignal
  net?: Net
}
/** 한 번 부를 때 기다리는 시간과, 실패하면 같은 모델에 다시 해 보는 횟수 */
export type Net = { timeout: number; maxRetries: number }
/** 처음에는 인자 없이, 그 뒤에는 도구 결과를 넣어 부른다 */
export type Next = (results?: Result[]) => Promise<Reply>
type Adapter = {
  models: (key: string, baseURL?: string) => Promise<string[]>
  start: (s: Start) => Next
}

const MAX_TOKENS = 16_000
export const NET: Net = { timeout: 60_000, maxRetries: 1 }

const claude = async (apiKey: string, baseURL?: string, net = NET) =>
  new (await import('@anthropic-ai/sdk')).default({ apiKey, authToken: null, baseURL, ...net })
const openai = async (apiKey: string, baseURL?: string, net = NET) =>
  new (await import('openai')).default({ apiKey, baseURL, ...net })
const gemini = async (apiKey: string, baseUrl?: string, { timeout } = NET) =>
  new (await import('@google/genai')).GoogleGenAI({
    apiKey,
    vertexai: false,
    httpOptions: { baseUrl, timeout },
  })

/** Gemini 가 안전상 답을 막은 이유들. 그 밖의 빈 답은 막은 것이 아니다 */
const BLOCKED = ['SAFETY', 'RECITATION', 'BLOCKLIST', 'PROHIBITED_CONTENT', 'SPII']

export const ADAPTERS: Record<Provider, Adapter> = {
  claude: {
    async models(key, baseURL) {
      const out: string[] = []
      for await (const m of (await claude(key, baseURL)).models.list()) out.push(m.id)
      return out
    },
    start({ key, baseURL, model, system, history, tools, signal, net }) {
      let client: Anthropic | undefined
      const messages: Anthropic.MessageParam[] = history.map((h) => ({
        role: h.role,
        content: h.text,
      }))
      return async (results) => {
        if (results)
          messages.push({
            role: 'user',
            content: results.map((r) => ({
              type: 'tool_result',
              tool_use_id: r.id,
              content: r.text,
              is_error: r.error,
            })),
          })
        client ??= await claude(key, baseURL, net)
        const r = await client.messages.create(
          {
            model,
            max_tokens: MAX_TOKENS,
            system,
            messages,
            cache_control: { type: 'ephemeral' },
            ...(tools.length && {
              tools: tools.map((t) => ({
                name: t.name,
                description: t.description,
                input_schema: t.schema as Anthropic.Tool.InputSchema,
              })),
            }),
          },
          { signal },
        )
        // 생각(thinking) 블록까지 받은 그대로 돌려보내야 한다
        messages.push({ role: 'assistant', content: r.content })
        const u = r.usage
        return {
          text: r.content.flatMap((b) => (b.type === 'text' ? [b.text] : [])).join('\n'),
          calls: r.content.flatMap((b) =>
            b.type === 'tool_use' ? [{ id: b.id, name: b.name, input: b.input }] : [],
          ),
          usage: {
            input: Math.ceil(
              u.input_tokens +
                (u.cache_creation_input_tokens ?? 0) * 1.25 +
                (u.cache_read_input_tokens ?? 0) * 0.1,
            ),
            output: u.output_tokens,
          },
          stop:
            r.stop_reason === 'refusal'
              ? 'refused'
              : r.stop_reason === 'max_tokens'
                ? 'cut'
                : undefined,
        }
      }
    },
  },

  openai: {
    async models(key, baseURL) {
      const out: string[] = []
      for await (const m of (await openai(key, baseURL)).models.list())
        if (
          /^(gpt|chatgpt|o\d)/.test(m.id) &&
          !/audio|image|realtime|tts|transcribe|search|instruct/.test(m.id)
        )
          out.push(m.id)
      return out.toSorted().toReversed()
    },
    start({ key, baseURL, model, system, history, tools, signal, net }) {
      let client: Awaited<ReturnType<typeof openai>> | undefined
      let previous: string | undefined
      return async (results) => {
        client ??= await openai(key, baseURL, net)
        const r = await client.responses.create(
          {
            model,
            instructions: system,
            max_output_tokens: MAX_TOKENS,
            previous_response_id: previous,
            input: results
              ? results.map((x) => ({
                  type: 'function_call_output' as const,
                  call_id: x.id,
                  output: x.error ? `오류: ${x.text}` : x.text,
                }))
              : history.map((h) => ({ role: h.role, content: h.text })),
            ...(tools.length && {
              tools: tools.map((t) => ({
                type: 'function' as const,
                name: t.name,
                description: t.description,
                parameters: t.schema,
                strict: false,
              })),
            }),
          },
          { signal },
        )
        previous = r.id
        const refused =
          r.incomplete_details?.reason === 'content_filter' ||
          r.output.some((o) => o.type === 'message' && o.content.some((c) => c.type === 'refusal'))
        return {
          text: r.output_text,
          calls: r.output.flatMap((o) =>
            o.type === 'function_call'
              ? [{ id: o.call_id, name: o.name, input: parse(o.arguments) }]
              : [],
          ),
          usage: { input: r.usage?.input_tokens ?? 0, output: r.usage?.output_tokens ?? 0 },
          stop: refused ? 'refused' : r.status === 'incomplete' ? 'cut' : undefined,
        }
      }
    },
  },

  gemini: {
    async models(key, baseURL) {
      const out: string[] = []
      for await (const m of await (await gemini(key, baseURL)).models.list())
        if (m.name && m.supportedActions?.includes('generateContent'))
          out.push(m.name.replace('models/', ''))
      return out
    },
    start({ key, baseURL, model, system, history, tools, signal, net }) {
      let client: Awaited<ReturnType<typeof gemini>> | undefined
      const contents: Content[] = history.map((h) => ({
        role: h.role === 'user' ? 'user' : 'model',
        parts: [{ text: h.text }],
      }))
      return async (results) => {
        if (results)
          contents.push({
            role: 'user',
            parts: results.map((r): Part => ({
              functionResponse: {
                ...(r.id && { id: r.id }),
                name: r.name,
                response: r.error ? { error: r.text } : { output: r.text },
              },
            })),
          })
        client ??= await gemini(key, baseURL, net)
        const r = await client.models.generateContent({
          model,
          contents,
          config: {
            systemInstruction: system,
            maxOutputTokens: MAX_TOKENS,
            abortSignal: signal,
            ...(tools.length && {
              tools: [
                {
                  functionDeclarations: tools.map((t) => ({
                    name: t.name,
                    description: t.description,
                    parametersJsonSchema: t.schema,
                  })),
                },
              ],
            }),
          },
        })
        const [c] = r.candidates ?? []
        // 생각 서명(thoughtSignature)이 들어 있어 받은 그대로 돌려보내야 한다
        if (c?.content) contents.push(c.content)
        const parts = c?.content?.parts ?? []
        const u = r.usageMetadata
        const blocked = r.promptFeedback?.blockReason || BLOCKED.includes(String(c?.finishReason))
        return {
          text: parts.flatMap((p) => (p.text && !p.thought ? [p.text] : [])).join(''),
          calls: parts.flatMap((p) =>
            p.functionCall
              ? [
                  {
                    id: p.functionCall.id ?? '',
                    name: p.functionCall.name ?? '',
                    input: p.functionCall.args,
                  },
                ]
              : [],
          ),
          usage: {
            input: (u?.promptTokenCount ?? 0) + (u?.toolUsePromptTokenCount ?? 0),
            output: (u?.candidatesTokenCount ?? 0) + (u?.thoughtsTokenCount ?? 0),
          },
          stop:
            c?.finishReason === 'MAX_TOKENS'
              ? 'cut'
              : !parts.length && blocked
                ? 'refused'
                : undefined,
        }
      }
    },
  },
}

function parse(json: string): unknown {
  try {
    return JSON.parse(json)
  } catch {
    return undefined // 도구가 입력이 잘못됐다고 AI 에게 알린다
  }
}

/** 화면에 그대로 보여 줄 오류 */
export class AiError extends Error {}
/** 이 모델만 못 쓰는 것이라 다음 모델에 물어보면 되는 오류 */
export class SkipError extends AiError {}

/** 세 회사의 오류를 사람이 할 일로 바꾼다. 세 SDK 모두 HTTP 오류에 status 를 단다 */
export function explain(e: unknown): string {
  if (e instanceof AiError) return e.message
  const { status, message = '' } = e as { status?: number; message?: string }
  if (status === 401 || status === 403 || /api key not valid/i.test(message))
    return 'API 키가 맞지 않습니다. 설정에서 키를 다시 넣어 주세요.'
  if (status === 404) return '그 이름의 모델이 없습니다. 설정에서 모델을 다시 골라 주세요.'
  // Gemini 는 분당 한도에 걸려도 billing 이라는 말을 넣으므로 429 를 먼저 본다
  if (status === 429)
    return 'AI 회사의 사용 한도에 걸렸습니다. 잠시 뒤에 다시 하거나 계정 잔액을 확인해 주세요.'
  if (status === 402 || /credit balance|billing/i.test(message))
    return 'AI 회사 계정의 잔액이나 결제 설정을 확인해 주세요.'
  if (status && status >= 500) return 'AI 회사 서버가 바쁩니다. 잠시 뒤에 다시 해 주세요.'
  if (status) return `AI 회사가 요청을 받지 않았습니다(${status}). ${message.slice(0, 200)}`
  return 'AI 회사에 연결하지 못했습니다. 인터넷 연결을 확인해 주세요.'
}
