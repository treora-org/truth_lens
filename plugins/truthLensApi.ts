import fs from 'node:fs'
import https from 'node:https'
import path from 'node:path'
import type { Connect } from 'vite'
import type { Plugin } from 'vite'
import { loadEnv } from 'vite'

type TavilyResult = { title?: string; url?: string; content?: string }

/** Refreshed on each dev/preview server boot; env values re-read on every API request. */
const runtime = {
  mode: 'development' as string,
  envDir: process.cwd() as string | false,
}

function resolveEnvDir(): string {
  if (typeof runtime.envDir === 'string' && runtime.envDir.length > 0) {
    return runtime.envDir
  }
  return process.cwd()
}

function stripBom(s: string): string {
  return s.charCodeAt(0) === 0xfeff ? s.slice(1) : s
}

/** Minimal .env line parser (same files as Vite; handles BOM and quoted values). */
function parseDotEnvFile(content: string): Record<string, string> {
  const out: Record<string, string> = {}
  const lines = stripBom(content).split(/\r?\n/)
  for (const raw of lines) {
    const line = raw.replace(/^\s*export\s+/i, '').trim()
    if (!line || line.startsWith('#')) continue
    const eq = line.indexOf('=')
    if (eq <= 0) continue
    const key = line.slice(0, eq).trim()
    if (!/^[A-Za-z_][\w]*$/.test(key)) continue
    let val = line.slice(eq + 1).trim()
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1).replace(/\\n/g, '\n')
    }
    out[key] = val
  }
  return out
}

function readDotEnvFromDisk(envDir: string, mode: string): Record<string, string> {
  const out: Record<string, string> = {}
  const files = [
    path.join(envDir, '.env'),
    path.join(envDir, '.env.local'),
    path.join(envDir, `.env.${mode}`),
    path.join(envDir, `.env.${mode}.local`),
  ]
  for (const file of files) {
    try {
      if (!fs.existsSync(file)) continue
      Object.assign(out, parseDotEnvFile(fs.readFileSync(file, 'utf8')))
    } catch {
      /* skip unreadable file */
    }
  }
  return out
}

function mergedProcessEnv(): Record<string, string> {
  const dir = resolveEnvDir()
  const fromDisk = readDotEnvFromDisk(dir, runtime.mode)
  const fromVite = loadEnv(runtime.mode, dir, '')
  return { ...fromDisk, ...fromVite }
}

function envKeys(): {
  openai: string
  groq: string
  groqModel: string
  tavily: string
  deepgram: string
} {
  const merged = mergedProcessEnv()
  const groqModel = (
    merged.GROQ_MODEL ||
    process.env.GROQ_MODEL ||
    'llama-3.3-70b-versatile'
  ).trim()
  return {
    openai: (merged.OPENAI_API_KEY || process.env.OPENAI_API_KEY || '').trim(),
    groq: (merged.GROQ_API_KEY || process.env.GROQ_API_KEY || '').trim(),
    groqModel: groqModel || 'llama-3.3-70b-versatile',
    tavily: (merged.TAVILY_API_KEY || process.env.TAVILY_API_KEY || '').trim(),
    deepgram: (merged.DEEPGRAM_API_KEY || process.env.DEEPGRAM_API_KEY || '').trim(),
  }
}

/** groq | openai | none — explicit FACT_CHECK_PROVIDER wins when set and key exists; else Groq if key, else OpenAI. */
function resolveFactCheckProvider(): 'groq' | 'openai' | 'none' {
  const merged = mergedProcessEnv()
  const explicit = String(
    merged.FACT_CHECK_PROVIDER || process.env.FACT_CHECK_PROVIDER || '',
  )
    .trim()
    .toLowerCase()
  const { openai, groq } = envKeys()
  if (explicit === 'openai') return openai ? 'openai' : 'none'
  if (explicit === 'groq') return groq ? 'groq' : 'none'
  if (groq) return 'groq'
  if (openai) return 'openai'
  return 'none'
}

/**
 * Corporate SSL inspection breaks Node TLS to api.deepgram.com, api.openai.com, etc.
 * Same rules for all outbound HTTPS in this plugin:
 * - Non-production Vite mode: relaxed verification by default.
 * - TRUTH_LENS_STRICT_SSL=1: always verify.
 * - TRUTH_LENS_INSECURE_SSL=0: force verify in dev.
 * - Production / vite preview: verify unless TRUTH_LENS_INSECURE_SSL=1.
 */
function allowRelaxedDevTls(): boolean {
  const merged = mergedProcessEnv()
  const strict = String(
    merged.TRUTH_LENS_STRICT_SSL || process.env.TRUTH_LENS_STRICT_SSL || '',
  )
    .trim()
    .toLowerCase()
  if (strict === '1' || strict === 'true' || strict === 'yes') {
    return false
  }

  const v = String(
    merged.TRUTH_LENS_INSECURE_SSL || process.env.TRUTH_LENS_INSECURE_SSL || '',
  )
    .trim()
    .toLowerCase()
  if (v === '1' || v === 'true' || v === 'yes') return true
  if (v === '0' || v === 'false' || v === 'no') return false

  const prod = runtime.mode === 'production'
  return !prod
}

function envDiagnostics(): {
  checkedDir: string
  dotEnvFound: boolean
  dotEnvLocalFound: boolean
} {
  const dir = resolveEnvDir()
  const dotEnv = path.join(dir, '.env')
  const dotEnvLocal = path.join(dir, '.env.local')
  return {
    checkedDir: dir,
    dotEnvFound: fs.existsSync(dotEnv),
    dotEnvLocalFound: fs.existsSync(dotEnvLocal),
  }
}

function readJsonBody(
  req: Connect.IncomingMessage,
): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    req.on('data', (c) => chunks.push(Buffer.from(c)))
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8')
        resolve(raw ? (JSON.parse(raw) as Record<string, unknown>) : {})
      } catch (err) {
        reject(err)
      }
    })
    req.on('error', reject)
  })
}

function readRawBody(req: Connect.IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    req.on('data', (c) => chunks.push(Buffer.from(c)))
    req.on('end', () => resolve(Buffer.concat(chunks)))
    req.on('error', reject)
  })
}

/** Node fetch often returns opaque "fetch failed"; https + Agent matches Deepgram path. */
function httpsPostBody(
  targetUrl: string,
  headers: Record<string, string>,
  body: Buffer,
  timeoutMs: number,
  serviceLabel: string,
): Promise<{ statusCode: number; body: string }> {
  return new Promise((resolve, reject) => {
    const u = new URL(targetUrl)
    const insecure = allowRelaxedDevTls()
    const agent = new https.Agent({ rejectUnauthorized: !insecure })
    const req = https.request(
      {
        hostname: u.hostname,
        port: u.port || 443,
        path: `${u.pathname}${u.search}`,
        method: 'POST',
        agent,
        headers: {
          ...headers,
          'Content-Length': String(body.length),
        },
      },
      (incoming) => {
        const chunks: Buffer[] = []
        incoming.on('data', (c) => chunks.push(Buffer.from(c)))
        incoming.on('end', () => {
          clearTimeout(t)
          resolve({
            statusCode: incoming.statusCode ?? 0,
            body: Buffer.concat(chunks).toString('utf8'),
          })
        })
      },
    )

    const t = setTimeout(() => {
      req.destroy(
        new Error(`${serviceLabel} request timed out after ${timeoutMs}ms`),
      )
    }, timeoutMs)

    req.on('error', (err) => {
      clearTimeout(t)
      reject(err)
    })

    req.write(body)
    req.end()
  })
}

function parseOpenAiHttpError(body: string): {
  message: string
  code?: string
} {
  try {
    const j = JSON.parse(body) as {
      error?: { message?: string; code?: string; type?: string }
    }
    const e = j.error
    if (e?.message) {
      return { message: e.message, code: e.code }
    }
  } catch {
    /* ignore */
  }
  return { message: body.slice(0, 500) }
}

function serializeNetError(err: unknown): { message: string; code?: string } {
  if (!err || typeof err !== 'object') {
    return { message: String(err) }
  }
  const e = err as NodeJS.ErrnoException & { cause?: unknown }
  const parts = [e.message]
  if (e.code) parts.push(`code=${e.code}`)
  if (e.syscall) parts.push(`syscall=${e.syscall}`)
  if (e.cause) parts.push(`cause=${String(e.cause)}`)
  return { message: parts.join(' '), code: e.code }
}

type DgWord = {
  word?: string
  punctuated_word?: string
  speaker?: number
}

type DgJson = {
  results?: {
    utterances?: { transcript?: string; speaker?: number }[]
    channels?: {
      alternatives?: {
        transcript?: string
        words?: DgWord[]
      }[]
    }[]
  }
}

function segmentWordsBySpeaker(words: DgWord[]): { text: string; speaker: number }[] {
  if (!words.length) return []
  const out: { text: string; speaker: number }[] = []
  let buf = ''
  let sp = Number(words[0]?.speaker ?? 0)
  for (const w of words) {
    const piece = String(w.punctuated_word ?? w.word ?? '').trim()
    if (!piece) continue
    const ws = Number(w.speaker ?? sp)
    if (ws !== sp && buf.trim()) {
      out.push({ text: buf.trim(), speaker: sp })
      buf = ''
      sp = ws
    }
    buf += (buf ? ' ' : '') + piece
  }
  if (buf.trim()) out.push({ text: buf.trim(), speaker: sp })
  return out
}

/** Deepgram sometimes omits `utterances` for short clips; fall back to words or transcript. */
function extractDeepgramUtterances(dg: DgJson): { text: string; speaker: number }[] {
  const raw = dg.results?.utterances ?? []
  if (raw.length) {
    return raw.map((u) => ({
      text: String(u.transcript ?? '').trim(),
      speaker: Number(u.speaker ?? 0),
    }))
  }
  const words = dg.results?.channels?.[0]?.alternatives?.[0]?.words
  if (words?.length) {
    return segmentWordsBySpeaker(words)
  }
  const tr = dg.results?.channels?.[0]?.alternatives?.[0]?.transcript
  if (tr?.trim()) {
    return [{ text: tr.trim(), speaker: 0 }]
  }
  return []
}

async function tavilySearch(
  apiKey: string,
  query: string,
): Promise<{ answer?: string; context: string; sources: { title: string; url: string }[] }> {
  const payload = Buffer.from(
    JSON.stringify({
      api_key: apiKey,
      query: query.slice(0, 400),
      search_depth: 'basic',
      max_results: 5,
      include_answer: true,
    }),
    'utf8',
  )
  const res = await httpsPostBody(
    'https://api.tavily.com/search',
    { 'Content-Type': 'application/json' },
    payload,
    60_000,
    'Tavily',
  )
  if (res.statusCode < 200 || res.statusCode >= 300) {
    throw new Error(`Tavily error ${res.statusCode}: ${res.body}`)
  }
  const data = JSON.parse(res.body) as {
    answer?: string
    results?: TavilyResult[]
  }
  const sources =
    data.results?.map((r) => ({
      title: String(r.title ?? 'Source'),
      url: String(r.url ?? ''),
    })) ?? []
  const snippets =
    data.results
      ?.map((r, i) => `[${i + 1}] ${r.title}\n${r.content ?? ''}`)
      .join('\n\n') ?? ''
  const context = [data.answer ? `Summary: ${data.answer}` : '', snippets]
    .filter(Boolean)
    .join('\n\n')
  return { answer: data.answer, context, sources }
}

export function truthLensApiPlugin(): Plugin {
  const handler: Connect.NextHandleFunction = async (req, res, next) => {
    const rawUrl = req.url ?? ''
    const url = rawUrl.split('?')[0] ?? ''

    if (url === '/api/config' && req.method === 'GET') {
      const { deepgram, openai, groq } = envKeys()
      const factCheckProvider = resolveFactCheckProvider()
      const diag = envDiagnostics()
      res.statusCode = 200
      res.setHeader('Content-Type', 'application/json')
      res.setHeader('Cache-Control', 'no-store')
      res.end(
        JSON.stringify({
          hasDeepgram: !!deepgram,
          hasOpenai: !!openai,
          hasGroq: !!groq,
          factCheckProvider,
          checkedDir: diag.checkedDir,
          dotEnvFound: diag.dotEnvFound,
          dotEnvLocalFound: diag.dotEnvLocalFound,
          insecureDeepgramTls: allowRelaxedDevTls(),
          relaxedDevTls: allowRelaxedDevTls(),
          viteMode: runtime.mode,
        }),
      )
      return
    }

    if (url === '/api/transcribe' && req.method === 'POST') {
      const dgKey = envKeys().deepgram
      if (!dgKey) {
        res.statusCode = 503
        res.setHeader('Content-Type', 'application/json')
        res.end(
          JSON.stringify({
            error: 'Missing DEEPGRAM_API_KEY in .env (project root) or environment.',
          }),
        )
        return
      }

      try {
        const audio = await readRawBody(req)
        if (audio.length < 250) {
          res.statusCode = 400
          res.setHeader('Content-Type', 'application/json')
          res.end(JSON.stringify({ error: 'Audio chunk too small.' }))
          return
        }

        const ctype = String(req.headers['content-type'] ?? 'audio/webm')
        const params = new URLSearchParams({
          model: 'nova-2',
          language: 'en',
          diarize: 'true',
          punctuate: 'true',
          utterances: 'true',
          smart_format: 'true',
        })

        const dgUrl = `https://api.deepgram.com/v1/listen?${params.toString()}`
        let dgRes: { statusCode: number; body: string }
        try {
          dgRes = await httpsPostBody(
            dgUrl,
            {
              Authorization: `Token ${dgKey}`,
              'Content-Type': ctype,
            },
            audio,
            120_000,
            'Deepgram',
          )
        } catch (netErr) {
          const { message, code } = serializeNetError(netErr)
          const certIssue =
            code === 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY' ||
            message.includes('UNABLE_TO_GET_ISSUER_CERT')
          res.statusCode = 502
          res.setHeader('Content-Type', 'application/json')
          res.end(
            JSON.stringify({
              error: 'Could not reach Deepgram (HTTPS)',
              detail: message,
              code: code ?? null,
              hint: certIssue
                ? 'If this persists in development, ensure Vite mode is not production, or set TRUTH_LENS_INSECURE_SSL=1. For strict TLS in dev set TRUTH_LENS_STRICT_SSL=1 and use NODE_EXTRA_CA_CERTS with your corporate root CA.'
                : undefined,
            }),
          )
          return
        }

        const rawText = dgRes.body
        if (dgRes.statusCode < 200 || dgRes.statusCode >= 300) {
          res.statusCode = 502
          res.setHeader('Content-Type', 'application/json')
          res.end(
            JSON.stringify({
              error: `Deepgram error ${dgRes.statusCode}`,
              detail: rawText.slice(0, 400),
            }),
          )
          return
        }

        let dgJson: DgJson
        try {
          dgJson = JSON.parse(rawText) as DgJson
        } catch {
          res.statusCode = 502
          res.setHeader('Content-Type', 'application/json')
          res.end(
            JSON.stringify({
              error: 'Deepgram returned non-JSON',
              detail: rawText.slice(0, 400),
            }),
          )
          return
        }
        const utterances = extractDeepgramUtterances(dgJson)

        res.statusCode = 200
        res.setHeader('Content-Type', 'application/json')
        res.end(JSON.stringify({ utterances }))
      } catch (e) {
        res.statusCode = 500
        res.setHeader('Content-Type', 'application/json')
        res.end(
          JSON.stringify({
            error: e instanceof Error ? e.message : 'Transcribe failed',
          }),
        )
      }
      return
    }

    if (!url.startsWith('/api/fact-check') || req.method !== 'POST') {
      return next()
    }

    const provider = resolveFactCheckProvider()
    const keys = envKeys()
    const apiKey = provider === 'groq' ? keys.groq : keys.openai
    const providerLabel = provider === 'groq' ? 'Groq' : 'OpenAI'
    if (!apiKey || provider === 'none') {
      res.statusCode = 503
      res.setHeader('Content-Type', 'application/json')
      res.end(
        JSON.stringify({
          error:
            'Missing GROQ_API_KEY or OPENAI_API_KEY in .env (project root) or environment. Optional: FACT_CHECK_PROVIDER=groq|openai. Restart the dev server after saving.',
        }),
      )
      return
    }

    try {
      const body = await readJsonBody(req)
      const claim = String(body.claim ?? '').trim()
      const speakerId = body.speakerId === 'B' ? 'B' : 'A'
      const debaterAName = String(body.debaterAName ?? 'Debater A').trim() || 'Debater A'
      const debaterBName = String(body.debaterBName ?? 'Debater B').trim() || 'Debater B'
      const speakerName = speakerId === 'A' ? debaterAName : debaterBName

      if (claim.length < 8) {
        res.statusCode = 400
        res.setHeader('Content-Type', 'application/json')
        res.end(JSON.stringify({ error: 'Claim too short to verify.' }))
        return
      }

      let webContext = ''
      let webSources: { title: string; url: string }[] = []
      const tavilyKey = envKeys().tavily
      if (tavilyKey) {
        try {
          const t = await tavilySearch(tavilyKey, claim)
          webContext = t.context
          webSources = t.sources
        } catch {
          webContext = '(Web search temporarily unavailable; using general knowledge.)'
        }
      }

      const system = `You are an impartial fact-checker for a live debate.
You receive a short claim attributed to a named speaker, optional web search snippets with [n] markers, and must judge factual accuracy.

Rules:
- Prefer the web snippets when present; otherwise use reliable general knowledge.
- If the claim is subjective, opinion, or a prediction, verdict must be "unverifiable".
- If partially wrong, verdict is "misleading" or "incorrect" and explain precisely.
- Be concise. JSON only, no markdown.

Return JSON with keys:
- verdict: one of "accurate" | "misleading" | "incorrect" | "unverifiable"
- headline: one short sentence for the UI (e.g. who was wrong and why)
- whatTheySaid: short paraphrase of the claim being checked
- correction: the best-supported truth; empty string if accurate or purely unverifiable opinion
- caveats: optional short note on uncertainty
- citedSourceIndexes: optional array of integers referring to [n] snippets that were decisive (empty if none)`

      const userPayload = {
        speakerId,
        speakerName,
        claim,
        webResearch: webContext || null,
      }

      const model =
        provider === 'groq' ? keys.groqModel : 'gpt-4o-mini'
      const chatUrl =
        provider === 'groq'
          ? 'https://api.groq.com/openai/v1/chat/completions'
          : 'https://api.openai.com/v1/chat/completions'

      const chatPayload = Buffer.from(
        JSON.stringify({
          model,
          temperature: 0.2,
          response_format: { type: 'json_object' },
          messages: [
            { role: 'system', content: system },
            {
              role: 'user',
              content: JSON.stringify(userPayload),
            },
          ],
        }),
        'utf8',
      )

      let ores: { statusCode: number; body: string }
      try {
        ores = await httpsPostBody(
          chatUrl,
          {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${apiKey}`,
          },
          chatPayload,
          120_000,
          providerLabel,
        )
      } catch (netErr) {
        const { message, code } = serializeNetError(netErr)
        res.statusCode = 502
        res.setHeader('Content-Type', 'application/json')
        res.end(
          JSON.stringify({
            error: `Could not reach ${providerLabel} (HTTPS)`,
            detail: message,
            code: code ?? null,
          }),
        )
        return
      }

      if (ores.statusCode < 200 || ores.statusCode >= 300) {
        const upstream = ores.statusCode
        const { message: openaiMsg, code: openaiCode } = parseOpenAiHttpError(
          ores.body,
        )
        const quota =
          upstream === 429 ||
          openaiCode === 'insufficient_quota' ||
          openaiMsg.toLowerCase().includes('quota')

        let clientStatus = 502
        if (quota) clientStatus = 429
        else if (upstream === 401 || upstream === 403) clientStatus = upstream
        else if (upstream === 400) clientStatus = 400
        else if (upstream >= 400 && upstream < 500) clientStatus = upstream

        const title = quota
          ? provider === 'groq'
            ? 'Groq rate limit or quota exceeded'
            : 'OpenAI billing: no credits or quota exceeded'
          : `${providerLabel} error ${upstream}`

        const detail = quota
          ? provider === 'groq'
            ? 'Check limits at https://console.groq.com/ and try again later.'
            : 'Add credits or a payment method at https://platform.openai.com/account/billing then try again.'
          : openaiMsg

        res.statusCode = clientStatus
        res.setHeader('Content-Type', 'application/json')
        res.end(
          JSON.stringify({
            error: title,
            detail,
            openaiCode: openaiCode ?? null,
            upstreamStatus: upstream,
          }),
        )
        return
      }

      let ojson: { choices?: { message?: { content?: string } }[] }
      try {
        ojson = JSON.parse(ores.body) as {
          choices?: { message?: { content?: string } }[]
        }
      } catch {
        res.statusCode = 502
        res.setHeader('Content-Type', 'application/json')
        res.end(
          JSON.stringify({
            error: `${providerLabel} returned non-JSON`,
            detail: ores.body.slice(0, 400),
          }),
        )
        return
      }
      const content = ojson.choices?.[0]?.message?.content ?? '{}'
      let parsed: Record<string, unknown>
      try {
        parsed = JSON.parse(content) as Record<string, unknown>
      } catch {
        parsed = {
          verdict: 'unverifiable',
          headline: 'Could not parse model response.',
          whatTheySaid: claim,
          correction: '',
          caveats: content.slice(0, 500),
        }
      }

      res.statusCode = 200
      res.setHeader('Content-Type', 'application/json')
      res.end(
        JSON.stringify({
          speakerId,
          speakerName,
          claim,
          verdict: String(parsed.verdict ?? 'unverifiable'),
          headline: String(parsed.headline ?? ''),
          whatTheySaid: String(parsed.whatTheySaid ?? claim),
          correction: String(parsed.correction ?? ''),
          caveats: String(parsed.caveats ?? ''),
          sources: webSources,
        }),
      )
    } catch (e) {
      res.statusCode = 500
      res.setHeader('Content-Type', 'application/json')
      res.end(
        JSON.stringify({
          error: e instanceof Error ? e.message : 'Unexpected server error',
        }),
      )
    }
  }

  return {
    name: 'truth-lens-api',
    configureServer(server) {
      runtime.mode = server.config.mode
      runtime.envDir =
        server.config.envDir === false
          ? server.config.root
          : (server.config.envDir ?? server.config.root)
      server.middlewares.use(handler)
    },
    configurePreviewServer(server) {
      runtime.mode = server.config.mode
      runtime.envDir =
        server.config.envDir === false
          ? server.config.root
          : (server.config.envDir ?? server.config.root)
      server.middlewares.use(handler)
    },
  }
}
