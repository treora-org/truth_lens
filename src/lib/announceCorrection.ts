import type { FactCheckResult } from '../types'

export function announceWrongClaim(
  result: FactCheckResult,
  options: { enabled: boolean },
): void {
  if (!options.enabled || typeof window === 'undefined') return
  const v = result.verdict.toLowerCase()
  if (v !== 'incorrect' && v !== 'misleading') return

  const synth = window.speechSynthesis
  synth.cancel()

  const parts = [
    `${result.speakerName} said something that appears incorrect or misleading.`,
    result.headline,
    result.correction ? `Here's the correction: ${result.correction}` : '',
  ].filter(Boolean)

  const u = new SpeechSynthesisUtterance(parts.join(' '))
  u.rate = 0.98
  u.pitch = 1
  synth.speak(u)
}
