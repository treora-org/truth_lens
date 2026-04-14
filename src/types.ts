export type SpeakerId = 'A' | 'B'

export type FactCheckResult = {
  id: string
  speakerId: SpeakerId
  speakerName: string
  claim: string
  verdict: string
  headline: string
  whatTheySaid: string
  correction: string
  caveats: string
  sources: { title: string; url: string }[]
  createdAt: number
}

export type TranscriptLine = {
  id: string
  speakerId: SpeakerId
  text: string
  at: number
}
