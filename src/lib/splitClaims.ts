/** Minimum characters for a claim to send to the fact checker (matches server). */
export const MIN_CLAIM_LEN = 8

/**
 * Pull fact-checkable segments from speech buffer. Handles end-of-buffer
 * punctuation (e.g. "… is wrong." with no space after the period).
 */
export function extractCompleteClaims(buffer: string): {
  complete: string[]
  rest: string
} {
  const s = buffer.trim()
  if (!s) return { complete: [], rest: '' }

  const complete: string[] = []
  let segStart = 0
  let i = 0

  while (i < s.length) {
    const ch = s[i]
    if (ch === '.' || ch === '?' || ch === '!') {
      const next = s[i + 1]
      if (/\d/.test(next ?? '')) {
        i++
        continue
      }
      const atWordEnd = i === s.length - 1 || /\s/.test(next ?? '')
      if (atWordEnd) {
        const phrase = s.slice(segStart, i + 1).trim()
        if (phrase.length >= MIN_CLAIM_LEN) complete.push(phrase)
        let j = i + 1
        while (j < s.length && /\s/.test(s[j])) j++
        segStart = j
        i = j
        continue
      }
    }
    i++
  }

  return { complete, rest: s.slice(segStart).trim() }
}
