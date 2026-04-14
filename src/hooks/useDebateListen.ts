import { useCallback, useEffect, useRef, useState } from 'react'
import type { FactCheckResult, SpeakerId, TranscriptLine } from '../types'
import { requestFactCheck } from '../lib/factCheck'
import { extractCompleteClaims, MIN_CLAIM_LEN } from '../lib/splitClaims'

type SpeechRecognitionLike = {
  continuous: boolean
  interimResults: boolean
  lang: string
  onresult: ((ev: SpeechRecognitionEventLike) => void) | null
  onerror: ((ev: { error?: string }) => void) | null
  onend: (() => void) | null
  start: () => void
  stop: () => void
}

type SpeechRecognitionEventLike = {
  resultIndex: number
  results: SpeechRecognitionResultListLike
}

type SpeechRecognitionResultListLike = {
  length: number
  [index: number]: { isFinal: boolean; 0: { transcript: string } }
}

const STALE_FLUSH_MIN_CHARS = 28
const STALE_FLUSH_PAUSE_MS = 3200

function getSpeechRecognitionCtor():
  | (new () => SpeechRecognitionLike)
  | undefined {
  const w = window as unknown as {
    SpeechRecognition?: new () => SpeechRecognitionLike
    webkitSpeechRecognition?: new () => SpeechRecognitionLike
  }
  return w.SpeechRecognition ?? w.webkitSpeechRecognition
}

export function useDebateListen(options: {
  enabled: boolean
  speakerMode: 'manual' | 'auto-silence'
  activeSpeaker: SpeakerId
  firstSpeaker: SpeakerId
  silenceMs?: number
  debaterAName: string
  debaterBName: string
  onFactCheck: (r: FactCheckResult) => void
  onFactCheckError: (message: string) => void
  onInferredSpeakerChange?: (id: SpeakerId) => void
}) {
  const {
    enabled,
    speakerMode,
    activeSpeaker,
    firstSpeaker,
    silenceMs = 2200,
    debaterAName,
    debaterBName,
    onFactCheck,
    onFactCheckError,
    onInferredSpeakerChange,
  } = options

  const [listening, setListening] = useState(false)
  const [browserSttSupported, setBrowserSttSupported] = useState(true)
  const [liveLine, setLiveLine] = useState('')
  const [lines, setLines] = useState<TranscriptLine[]>([])

  const recRef = useRef<SpeechRecognitionLike | null>(null)
  const bufferRef = useRef('')
  const activeSpeakerRef = useRef(activeSpeaker)
  const inferredSpeakerRef = useRef(firstSpeaker)
  const namesRef = useRef({ debaterAName, debaterBName })
  const inFlightRef = useRef<Set<string>>(new Set())
  const listeningRef = useRef(false)
  const lastFinalSpeechAtRef = useRef(0)
  const lastFinalBatchAtRef = useRef(0)
  const speakerModeRef = useRef(speakerMode)
  const silenceMsRef = useRef(silenceMs)

  useEffect(() => {
    activeSpeakerRef.current = activeSpeaker
  }, [activeSpeaker])

  useEffect(() => {
    inferredSpeakerRef.current = firstSpeaker
  }, [firstSpeaker])

  useEffect(() => {
    namesRef.current = { debaterAName, debaterBName }
  }, [debaterAName, debaterBName])

  useEffect(() => {
    listeningRef.current = listening
  }, [listening])

  useEffect(() => {
    speakerModeRef.current = speakerMode
  }, [speakerMode])

  useEffect(() => {
    silenceMsRef.current = silenceMs
  }, [silenceMs])

  const utteranceSpeaker = useCallback((): SpeakerId => {
    return speakerModeRef.current === 'manual'
      ? activeSpeakerRef.current
      : inferredSpeakerRef.current
  }, [])

  useEffect(() => {
    if (enabled) return
    setBrowserSttSupported(!!getSpeechRecognitionCtor())
  }, [enabled])

  const runChecks = useCallback(
    async (sentences: string[], speakerId: SpeakerId) => {
      const { debaterAName: a, debaterBName: b } = namesRef.current
      for (const claim of sentences) {
        const trimmed = claim.trim()
        if (trimmed.length < MIN_CLAIM_LEN) continue
        const key = `${speakerId}:${trimmed}`
        if (inFlightRef.current.has(key)) continue
        inFlightRef.current.add(key)
        try {
          const result = await requestFactCheck({
            claim: trimmed,
            speakerId,
            debaterAName: a,
            debaterBName: b,
          })
          onFactCheck(result)
        } catch (e) {
          onFactCheckError(e instanceof Error ? e.message : String(e))
        } finally {
          inFlightRef.current.delete(key)
        }
      }
    },
    [onFactCheck, onFactCheckError],
  )

  const pushLinesAndCheck = useCallback(
    (texts: string[], speakerId: SpeakerId) => {
      if (!texts.length) return
      setLines((prev) => [
        ...prev,
        ...texts.map((text) => ({
          id: crypto.randomUUID(),
          speakerId,
          text,
          at: Date.now(),
        })),
      ])
      void runChecks(texts, speakerId)
    },
    [runChecks],
  )

  const flushBuffer = useCallback(() => {
    const { complete, rest } = extractCompleteClaims(bufferRef.current)
    bufferRef.current = rest
    if (complete.length) {
      pushLinesAndCheck(complete, utteranceSpeaker())
    }
  }, [pushLinesAndCheck, utteranceSpeaker])

  const flushStaleRunOn = useCallback(() => {
    const buf = bufferRef.current.trim()
    if (buf.length < STALE_FLUSH_MIN_CHARS) return
    if (Date.now() - lastFinalSpeechAtRef.current < STALE_FLUSH_PAUSE_MS) return
    if (/[.!?]$/.test(buf)) return
    bufferRef.current = ''
    pushLinesAndCheck([buf], utteranceSpeaker())
  }, [pushLinesAndCheck, utteranceSpeaker])

  useEffect(() => {
    if (!enabled) {
      listeningRef.current = false
      try {
        recRef.current?.stop()
      } catch {
        /* ignore */
      }
      recRef.current = null
      return
    }

    const Ctor = getSpeechRecognitionCtor()
    if (!Ctor) {
      setBrowserSttSupported(false)
      return
    }
    setBrowserSttSupported(true)

    const rec = new Ctor()
    rec.continuous = true
    rec.interimResults = true
    rec.lang = 'en-US'

    rec.onresult = (event: SpeechRecognitionEventLike) => {
      let interim = ''
      let gapChecked = false
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const r = event.results[i]
        const piece = r[0]?.transcript ?? ''
        if (r.isFinal) {
          if (!gapChecked) {
            gapChecked = true
            const gap = Date.now() - lastFinalBatchAtRef.current
            if (
              speakerModeRef.current === 'auto-silence' &&
              lastFinalBatchAtRef.current > 0 &&
              gap > silenceMsRef.current
            ) {
              const next = inferredSpeakerRef.current === 'A' ? 'B' : 'A'
              inferredSpeakerRef.current = next
              onInferredSpeakerChange?.(next)
            }
          }
          lastFinalSpeechAtRef.current = Date.now()
          bufferRef.current = `${bufferRef.current} ${piece}`.trim()
          const { complete, rest } = extractCompleteClaims(bufferRef.current)
          bufferRef.current = rest
          if (complete.length) {
            pushLinesAndCheck(complete, utteranceSpeaker())
          }
        } else {
          interim += piece
        }
      }
      if (gapChecked) {
        lastFinalBatchAtRef.current = Date.now()
      }
      setLiveLine(`${bufferRef.current} ${interim}`.trim())
    }

    rec.onerror = (ev) => {
      const code = ev.error ?? 'unknown'
      if (code === 'aborted' || code === 'no-speech') return
      onFactCheckError(`Speech recognition: ${code}`)
    }

    rec.onend = () => {
      if (listeningRef.current) {
        try {
          rec.start()
        } catch {
          setListening(false)
        }
      }
    }

    recRef.current = rec
    return () => {
      listeningRef.current = false
      rec.onresult = null
      rec.onerror = null
      rec.onend = null
      try {
        rec.stop()
      } catch {
        /* ignore */
      }
      recRef.current = null
    }
  }, [enabled, onFactCheckError, onInferredSpeakerChange, pushLinesAndCheck, utteranceSpeaker])

  useEffect(() => {
    if (!listening || !enabled) return
    const id = window.setInterval(() => {
      flushBuffer()
      flushStaleRunOn()
    }, 2200)
    return () => window.clearInterval(id)
  }, [listening, enabled, flushBuffer, flushStaleRunOn])

  const start = useCallback(() => {
    if (!enabled) return
    const rec = recRef.current
    if (!rec) return
    listeningRef.current = true
    lastFinalSpeechAtRef.current = Date.now()
    lastFinalBatchAtRef.current = 0
    if (speakerModeRef.current === 'auto-silence') {
      inferredSpeakerRef.current = firstSpeaker
      onInferredSpeakerChange?.(firstSpeaker)
    }
    try {
      rec.start()
      setListening(true)
    } catch {
      listeningRef.current = false
      onFactCheckError('Could not start microphone listening.')
    }
  }, [enabled, firstSpeaker, onFactCheckError, onInferredSpeakerChange])

  const stop = useCallback(() => {
    listeningRef.current = false
    setListening(false)
    setLiveLine('')
    flushBuffer()
    const tail = bufferRef.current.trim()
    bufferRef.current = ''
    if (tail.length >= MIN_CLAIM_LEN) {
      pushLinesAndCheck([tail], utteranceSpeaker())
    }
    try {
      recRef.current?.stop()
    } catch {
      /* ignore */
    }
  }, [flushBuffer, pushLinesAndCheck, utteranceSpeaker])

  return {
    supported: browserSttSupported,
    listening,
    liveLine,
    lines,
    start,
    stop,
  }
}
