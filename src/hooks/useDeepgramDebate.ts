import { useCallback, useEffect, useRef, useState } from 'react'
import type { FactCheckResult, SpeakerId, TranscriptLine } from '../types'
import { requestFactCheck } from '../lib/factCheck'
import {
  concatFloat32,
  downmixToMono,
  encodeWavMonoPcm16,
  floatTo16BitPCM,
} from '../lib/pcmWav'
import { extractCompleteClaims, MIN_CLAIM_LEN } from '../lib/splitClaims'

/**
 * MediaRecorder WebM chunks are often rejected by Deepgram as "corrupt or unsupported".
 * We capture mono PCM via Web Audio API and send standard WAV files instead.
 */

type Utterance = { text: string; speaker: number }

function mapDeepgramSpeaker(
  dgSpeaker: number,
  map0To: SpeakerId,
): SpeakerId {
  const isEven = dgSpeaker % 2 === 0
  if (map0To === 'A') return isEven ? 'A' : 'B'
  return isEven ? 'B' : 'A'
}

const FLUSH_INTERVAL_MS = 2800

function getAudioContextCtor(): typeof AudioContext | undefined {
  const w = window as unknown as {
    AudioContext?: typeof AudioContext
    webkitAudioContext?: typeof AudioContext
  }
  return w.AudioContext ?? w.webkitAudioContext
}

export function useDeepgramDebate(options: {
  enabled: boolean
  debaterAName: string
  debaterBName: string
  map0ToSide: SpeakerId
  onFactCheck: (r: FactCheckResult) => void
  onError: (message: string) => void
}) {
  const {
    enabled,
    debaterAName,
    debaterBName,
    map0ToSide,
    onFactCheck,
    onError,
  } = options

  const [listening, setListening] = useState(false)
  const [lines, setLines] = useState<TranscriptLine[]>([])
  const [busy, setBusy] = useState(false)

  const streamRef = useRef<MediaStream | null>(null)
  const audioCtxRef = useRef<AudioContext | null>(null)
  const processorRef = useRef<ScriptProcessorNode | null>(null)
  const sourceRef = useRef<MediaStreamAudioSourceNode | null>(null)
  const gainRef = useRef<GainNode | null>(null)
  const flushTimerRef = useRef<number>(0)
  const chainRef = useRef(Promise.resolve())

  const pendingChunksRef = useRef<Float32Array[]>([])
  const pendingSamplesRef = useRef(0)
  const sampleRateRef = useRef(48000)

  const namesRef = useRef({ debaterAName, debaterBName })
  const mapRef = useRef(map0ToSide)
  const inFlightRef = useRef<Set<string>>(new Set())

  useEffect(() => {
    namesRef.current = { debaterAName, debaterBName }
  }, [debaterAName, debaterBName])

  useEffect(() => {
    mapRef.current = map0ToSide
  }, [map0ToSide])

  const runChecks = useCallback(
    async (claims: string[], speakerId: SpeakerId) => {
      const { debaterAName: a, debaterBName: b } = namesRef.current
      for (const raw of claims) {
        const claim = raw.trim()
        if (claim.length < MIN_CLAIM_LEN) continue
        const key = `${speakerId}:${claim}`
        if (inFlightRef.current.has(key)) continue
        inFlightRef.current.add(key)
        try {
          const result = await requestFactCheck({
            claim,
            speakerId,
            debaterAName: a,
            debaterBName: b,
          })
          onFactCheck(result)
        } catch (e) {
          onError(e instanceof Error ? e.message : String(e))
        } finally {
          inFlightRef.current.delete(key)
        }
      }
    },
    [onFactCheck, onError],
  )

  const ingestUtterances = useCallback(
    (utterances: Utterance[]) => {
      for (const u of utterances) {
        const text = u.text.trim()
        if (text.length < MIN_CLAIM_LEN) continue
        const sid = mapDeepgramSpeaker(Number(u.speaker) || 0, mapRef.current)
        const { complete, rest } = extractCompleteClaims(text)
        let chunks = [...complete]
        if (rest.length >= MIN_CLAIM_LEN) chunks.push(rest)
        if (chunks.length === 0 && text.length >= MIN_CLAIM_LEN) {
          chunks = [text]
        }
        if (!chunks.length) continue
        setLines((prev) => [
          ...prev,
          ...chunks.map((t) => ({
            id: crypto.randomUUID(),
            speakerId: sid,
            text: t,
            at: Date.now(),
          })),
        ])
        void runChecks(chunks, sid)
      }
    },
    [runChecks],
  )

  const processWavBlob = useCallback(
    async (blob: Blob) => {
      if (blob.size < 2000) return
      setBusy(true)
      try {
        const res = await fetch('/api/transcribe', {
          method: 'POST',
          headers: {
            'Content-Type': 'audio/wav',
          },
          body: blob,
        })
        const data = (await res.json()) as {
          error?: string
          detail?: string
          code?: string | null
          hint?: string
          utterances?: Utterance[]
        }
        if (!res.ok) {
          const detail = String(data.detail ?? '')
          const bits = [
            data.error ?? `Transcribe failed (${res.status})`,
            detail.slice(0, 300),
            data.hint,
          ].filter(Boolean)
          throw new Error(bits.join(' '))
        }
        if (data.utterances?.length) ingestUtterances(data.utterances)
      } catch (e) {
        onError(e instanceof Error ? e.message : String(e))
      } finally {
        setBusy(false)
      }
    },
    [ingestUtterances, onError],
  )

  const flushPendingToWav = useCallback(() => {
    const chunks = pendingChunksRef.current
    const n = pendingSamplesRef.current
    const sr = sampleRateRef.current
    const minFlush = Math.floor(sr * 1.5)
    if (n < minFlush || !chunks.length) return
    pendingChunksRef.current = []
    pendingSamplesRef.current = 0

    const merged = concatFloat32(chunks)
    const pcm = floatTo16BitPCM(merged)
    const wav = encodeWavMonoPcm16(pcm, sampleRateRef.current)
    const blob = new Blob([wav], { type: 'audio/wav' })
    chainRef.current = chainRef.current.then(() => processWavBlob(blob))
  }, [processWavBlob])

  const teardownAudio = useCallback(() => {
    if (flushTimerRef.current) {
      window.clearInterval(flushTimerRef.current)
      flushTimerRef.current = 0
    }
    pendingChunksRef.current = []
    pendingSamplesRef.current = 0
    try {
      processorRef.current?.disconnect()
    } catch {
      /* ignore */
    }
    try {
      sourceRef.current?.disconnect()
    } catch {
      /* ignore */
    }
    try {
      gainRef.current?.disconnect()
    } catch {
      /* ignore */
    }
    processorRef.current = null
    sourceRef.current = null
    gainRef.current = null

    const ctx = audioCtxRef.current
    audioCtxRef.current = null
    if (ctx && ctx.state !== 'closed') {
      void ctx.close().catch(() => {
        /* ignore */
      })
    }

    streamRef.current?.getTracks().forEach((t) => t.stop())
    streamRef.current = null
  }, [])

  useEffect(() => {
    if (enabled) return
    teardownAudio()
    setListening(false)
    chainRef.current = Promise.resolve()
  }, [enabled, teardownAudio])

  const start = useCallback(async () => {
    if (!enabled) return
    teardownAudio()

    const Ctor = getAudioContextCtor()
    if (!Ctor) {
      onError('Web Audio API is not available in this browser.')
      return
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
        },
      })
      streamRef.current = stream

      const ctx = new Ctor()
      audioCtxRef.current = ctx
      await ctx.resume()
      sampleRateRef.current = ctx.sampleRate

      const source = ctx.createMediaStreamSource(stream)
      sourceRef.current = source

      const bufferSize = 4096
      const processor = ctx.createScriptProcessor(bufferSize, 2, 1)
      processorRef.current = processor

      processor.onaudioprocess = (ev) => {
        const mono = downmixToMono(ev.inputBuffer)
        pendingChunksRef.current.push(mono)
        pendingSamplesRef.current += mono.length
      }

      const gain = ctx.createGain()
      gain.gain.value = 0
      gainRef.current = gain

      source.connect(processor)
      processor.connect(gain)
      gain.connect(ctx.destination)

      flushTimerRef.current = window.setInterval(() => {
        flushPendingToWav()
      }, FLUSH_INTERVAL_MS)

      setListening(true)
    } catch {
      onError('Microphone access was denied or is unavailable.')
      teardownAudio()
    }
  }, [enabled, onError, teardownAudio, flushPendingToWav])

  const stop = useCallback(() => {
    setListening(false)
    if (flushTimerRef.current) {
      window.clearInterval(flushTimerRef.current)
      flushTimerRef.current = 0
    }
    const proc = processorRef.current
    if (proc) proc.onaudioprocess = null

    flushPendingToWav()

    const chunks = pendingChunksRef.current
    const n = pendingSamplesRef.current
    const minTail = Math.floor(sampleRateRef.current * 0.35)
    if (n >= minTail && chunks.length) {
      const merged = concatFloat32(chunks)
      pendingChunksRef.current = []
      pendingSamplesRef.current = 0
      const pcm = floatTo16BitPCM(merged)
      const wav = encodeWavMonoPcm16(pcm, sampleRateRef.current)
      const blob = new Blob([wav], { type: 'audio/wav' })
      void processWavBlob(blob)
    } else {
      pendingChunksRef.current = []
      pendingSamplesRef.current = 0
    }
    teardownAudio()
  }, [flushPendingToWav, processWavBlob, teardownAudio])

  return {
    listening,
    lines,
    busy,
    start,
    stop,
  }
}
