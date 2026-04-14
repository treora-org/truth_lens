import type { FactCheckResult, SpeakerId } from '../types'

async function readJsonSafe(res: Response): Promise<Record<string, unknown>> {
  const text = await res.text()
  try {
    return JSON.parse(text) as Record<string, unknown>
  } catch {
    return {
      error: `Invalid response (${res.status}). Is the dev server running? First line: ${text.slice(0, 120)}`,
    }
  }
}

export async function requestFactCheck(params: {
  claim: string
  speakerId: SpeakerId
  debaterAName: string
  debaterBName: string
}): Promise<FactCheckResult> {
  const res = await fetch('/api/fact-check', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  })
  const data = await readJsonSafe(res)
  if (!res.ok) {
    const errTitle = String(data.error ?? `Request failed (${res.status})`)
    const detail = data.detail != null ? String(data.detail) : ''
    const code =
      data.openaiCode != null ? ` [${String(data.openaiCode)}]` : ''
    const combined = [errTitle, detail ? `— ${detail}` : '', code].filter(Boolean).join(' ')
    throw new Error(combined.slice(0, 900))
  }
  return {
    id: crypto.randomUUID(),
    speakerId: params.speakerId,
    speakerName: String(data.speakerName ?? ''),
    claim: String(data.claim ?? params.claim),
    verdict: String(data.verdict ?? 'unverifiable'),
    headline: String(data.headline ?? ''),
    whatTheySaid: String(data.whatTheySaid ?? ''),
    correction: String(data.correction ?? ''),
    caveats: String(data.caveats ?? ''),
    sources: Array.isArray(data.sources)
      ? (data.sources as { title: string; url: string }[])
      : [],
    createdAt: Date.now(),
  }
}
