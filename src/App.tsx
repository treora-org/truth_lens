import { useCallback, useEffect, useMemo, useState } from 'react'
import './App.css'
import { announceWrongClaim } from './lib/announceCorrection'
import { requestFactCheck } from './lib/factCheck'
import { useApiConfig } from './hooks/useApiConfig'
import { useDeepgramDebate } from './hooks/useDeepgramDebate'
import { useDebateListen } from './hooks/useDebateListen'
import type { FactCheckResult, SpeakerId } from './types'

function verdictClass(verdict: string): string {
  const v = verdict.toLowerCase()
  if (v === 'accurate') return 'verdict-accurate'
  if (v === 'incorrect' || v === 'misleading') return 'verdict-bad'
  return 'verdict-neutral'
}

export default function App() {
  const api = useApiConfig()

  const [debaterAName, setDebaterAName] = useState('Debater A')
  const [debaterBName, setDebaterBName] = useState('Debater B')
  const [firstSpeaker, setFirstSpeaker] = useState<SpeakerId>('A')
  const [dgMap0To, setDgMap0To] = useState<SpeakerId>('A')
  const [speakCorrections, setSpeakCorrections] = useState(true)
  const [inferredSpeaker, setInferredSpeaker] = useState<SpeakerId>('A')

  const [flags, setFlags] = useState<FactCheckResult[]>([])
  const [errorBanner, setErrorBanner] = useState<string | null>(null)
  const [apiTesting, setApiTesting] = useState(false)

  const ready = api.status === 'ready'
  const hasDeepgram = ready && api.hasDeepgram
  const hasFactCheck = ready && api.factCheckProvider !== 'none'
  const factCheckLabel =
    ready && api.factCheckProvider === 'groq'
      ? 'Groq'
      : ready && api.factCheckProvider === 'openai'
        ? 'OpenAI'
        : ''
  const apiDiag =
    ready
      ? {
          checkedDir: api.checkedDir,
          dotEnvFound: api.dotEnvFound,
          dotEnvLocalFound: api.dotEnvLocalFound,
        }
      : null

  const onFactCheckError = useCallback((message: string) => {
    setErrorBanner(message)
    window.setTimeout(() => setErrorBanner(null), 10000)
  }, [])

  const onFactCheck = useCallback(
    (r: FactCheckResult) => {
      setFlags((prev) => [r, ...prev].slice(0, 40))
      announceWrongClaim(r, { enabled: speakCorrections })
    },
    [speakCorrections],
  )

  const browser = useDebateListen({
    enabled: ready && !hasDeepgram,
    speakerMode: 'auto-silence',
    activeSpeaker: 'A',
    firstSpeaker,
    silenceMs: 2200,
    debaterAName,
    debaterBName,
    onFactCheck,
    onFactCheckError,
    onInferredSpeakerChange: setInferredSpeaker,
  })

  const deepgram = useDeepgramDebate({
    enabled: ready && hasDeepgram,
    debaterAName,
    debaterBName,
    map0ToSide: dgMap0To,
    onFactCheck,
    onError: onFactCheckError,
  })

  const listening = hasDeepgram ? deepgram.listening : browser.listening
  const lines = hasDeepgram ? deepgram.lines : browser.lines
  const liveLine = hasDeepgram ? '' : browser.liveLine
  const transcribing = hasDeepgram && deepgram.busy
  const canListen = hasDeepgram || browser.supported

  const startDebate = useCallback(() => {
    if (!hasFactCheck) {
      setErrorBanner(
        'No fact-check API key loaded. Add GROQ_API_KEY or OPENAI_API_KEY to a .env file next to package.json, save, then restart npm run dev.',
      )
      return
    }
    setErrorBanner(null)
    if (hasDeepgram) void deepgram.start()
    else browser.start()
  }, [browser, deepgram, hasDeepgram, hasFactCheck])

  const stopDebate = useCallback(() => {
    window.speechSynthesis?.cancel()
    if (hasDeepgram) deepgram.stop()
    else browser.stop()
  }, [browser, deepgram, hasDeepgram])

  const runSampleFactCheck = useCallback(async () => {
    setApiTesting(true)
    setErrorBanner(null)
    try {
      const r = await requestFactCheck({
        claim:
          'The Great Wall of China is visible from the Moon with the naked eye.',
        speakerId: 'A',
        debaterAName,
        debaterBName,
      })
      setFlags((prev) => [r, ...prev].slice(0, 40))
      announceWrongClaim(r, { enabled: speakCorrections })
    } catch (e) {
      setErrorBanner(e instanceof Error ? e.message : String(e))
      window.setTimeout(() => setErrorBanner(null), 12000)
    } finally {
      setApiTesting(false)
    }
  }, [debaterAName, debaterBName, speakCorrections])

  useEffect(() => {
    setInferredSpeaker(firstSpeaker)
  }, [firstSpeaker])

  const modeHint = useMemo(() => {
    if (!ready) return ''
    if (hasDeepgram) {
      return 'Speaker detection uses Deepgram diarization on short audio slices from one microphone.'
    }
    return 'Speaker detection uses pauses: after about 2.2 seconds of silence, the next phrase is assigned to the other debater. Same person speaking twice with a long pause may be mislabeled.'
  }, [ready, hasDeepgram])

  if (api.status === 'loading') {
    return (
      <div className="app app-center">
        <p className="muted">Loading…</p>
      </div>
    )
  }

  return (
    <div className="app">
      <header className="hero-bar">
        <div className="brand">
          <span className="logo-dot" aria-hidden />
          <div>
            <h1>Truth Lens</h1>
            <p className="tagline">
              Enter both names, start the session, and the app listens, fact-checks,
              and speaks up when someone gets it wrong—who said it and what is more
              accurate.
            </p>
          </div>
        </div>
      </header>

      {errorBanner ? (
        <div className="banner banner-error" role="alert">
          {errorBanner}
        </div>
      ) : null}

      {ready && hasFactCheck && hasDeepgram ? (
        <div className="banner banner-ok" role="status">
          Server detected <strong>{factCheckLabel}</strong> (fact-check) and{' '}
          <strong>Deepgram</strong> keys. Start debate for diarized transcription and
          fact checks.
        </div>
      ) : null}

      {ready && hasFactCheck && !hasDeepgram ? (
        <div className="banner banner-warn" role="status">
          Deepgram key not detected — using browser speech with pause-based speaker
          guessing. Add <code>DEEPGRAM_API_KEY</code> to <code>.env</code> and restart
          the dev server for automatic speaker labels.
        </div>
      ) : null}

      {ready && !hasFactCheck ? (
        <div className="banner banner-error" role="alert">
          <p>
            No <strong>Groq</strong> or <strong>OpenAI</strong> key detected for
            fact-checking. The server reads <code>GROQ_API_KEY</code> or{' '}
            <code>OPENAI_API_KEY</code> from a real <code>.env</code> or{' '}
            <code>.env.local</code> file (not only <code>.env.example</code>).
          </p>
          {apiDiag?.checkedDir ? (
            <p className="diag-line">
              Env directory: <code>{apiDiag.checkedDir}</code>
              <br />
              <code>.env</code> present: {apiDiag.dotEnvFound ? 'yes' : 'no'} ·{' '}
              <code>.env.local</code> present: {apiDiag.dotEnvLocalFound ? 'yes' : 'no'}
            </p>
          ) : null}
          {!apiDiag?.dotEnvFound && !apiDiag?.dotEnvLocalFound ? (
            <p>
              Create <code>.env</code> or <code>.env.local</code> next to{' '}
              <code>package.json</code>, add <code>GROQ_API_KEY=…</code> or{' '}
              <code>OPENAI_API_KEY=sk-…</code>, save, then restart <code>npm run dev</code>{' '}
              and reload this page.
            </p>
          ) : (
            <p>
              A dotenv file exists but neither key is set (or{' '}
              <code>FACT_CHECK_PROVIDER</code> points at a missing key). Fix spelling,
              save, restart <code>npm run dev</code>, and reload.
            </p>
          )}
        </div>
      ) : null}

      {!canListen ? (
        <div className="banner banner-warn">
          This browser does not support the speech pipeline. Add{' '}
          <code>DEEPGRAM_API_KEY</code> for cloud transcription, or use Chrome or Edge
          for built-in speech recognition.
        </div>
      ) : null}

      <section className="panel setup-panel">
        <h2>1. Debater names</h2>
        <div className="name-row">
          <label>
            <span>Side A</span>
            <input
              value={debaterAName}
              onChange={(e) => setDebaterAName(e.target.value)}
              disabled={listening}
            />
          </label>
          <label>
            <span>Side B</span>
            <input
              value={debaterBName}
              onChange={(e) => setDebaterBName(e.target.value)}
              disabled={listening}
            />
          </label>
        </div>

        <div className="options-block">
          <label className="check-row">
            <input
              type="checkbox"
              checked={speakCorrections}
              onChange={(e) => setSpeakCorrections(e.target.checked)}
              disabled={listening}
            />
            <span>Speak corrections aloud when someone is wrong or misleading</span>
          </label>
        </div>

        {!hasDeepgram ? (
          <div className="options-block">
            <p className="field-label">Who speaks first (for pause-based detection)</p>
            <div className="segmented">
              <button
                type="button"
                className={firstSpeaker === 'A' ? 'on' : ''}
                disabled={listening}
                onClick={() => setFirstSpeaker('A')}
              >
                {debaterAName}
              </button>
              <button
                type="button"
                className={firstSpeaker === 'B' ? 'on' : ''}
                disabled={listening}
                onClick={() => setFirstSpeaker('B')}
              >
                {debaterBName}
              </button>
            </div>
          </div>
        ) : (
          <div className="options-block">
            <p className="field-label">Map Deepgram “speaker 0” to</p>
            <div className="segmented">
              <button
                type="button"
                className={dgMap0To === 'A' ? 'on' : ''}
                disabled={listening}
                onClick={() => setDgMap0To('A')}
              >
                Side A ({debaterAName})
              </button>
              <button
                type="button"
                className={dgMap0To === 'B' ? 'on' : ''}
                disabled={listening}
                onClick={() => setDgMap0To('B')}
              >
                Side B ({debaterBName})
              </button>
            </div>
          </div>
        )}

        <p className="hint mode-hint">{modeHint}</p>
      </section>

      <section className="panel speaker-panel">
        <h2>2. Start debate</h2>
        <div className="listen-row">
          {!listening ? (
            <button
              type="button"
              className="btn-primary"
              disabled={!hasFactCheck}
              onClick={startDebate}
            >
              Start debate
            </button>
          ) : (
            <button type="button" className="btn-danger" onClick={stopDebate}>
              Stop debate
            </button>
          )}
          <span className={`status-pill ${listening ? 'on' : ''}`}>
            {listening ? 'Listening' : 'Stopped'}
          </span>
          {transcribing ? (
            <span className="status-pill dim">Transcribing chunk…</span>
          ) : null}
          <button
            type="button"
            className="btn-secondary"
            disabled={apiTesting || !hasFactCheck}
            onClick={() => void runSampleFactCheck()}
          >
            {apiTesting ? 'Testing…' : 'Test fact-check'}
          </button>
        </div>
        {!hasDeepgram && listening ? (
          <p className="inferred-banner">
            Inferred active debater:{' '}
            <strong>{inferredSpeaker === 'A' ? debaterAName : debaterBName}</strong>
          </p>
        ) : null}
      </section>

      <div className="grid-two">
        <section className="panel transcript-panel">
          <h2>Transcript</h2>
          {hasDeepgram && listening ? (
            <p className="deepgram-hint">
              Audio is captured as PCM and sent as WAV to Deepgram (more reliable
              than browser WebM). Transcript updates about every few seconds. Try a
              clearly false sentence to test fact checks.
            </p>
          ) : null}
          <div className="scroll-box">
            {lines.length === 0 && !liveLine ? (
              <p className="muted">Claims appear here as each debater speaks.</p>
            ) : null}
            <ul className="transcript">
              {lines.map((line) => (
                <li
                  key={line.id}
                  className={line.speakerId === 'A' ? 'side-a' : 'side-b'}
                >
                  <span className="who">
                    {line.speakerId === 'A' ? debaterAName : debaterBName}
                  </span>
                  <span className="text">{line.text}</span>
                </li>
              ))}
            </ul>
            {liveLine ? (
              <p className="live-caption">
                <span className="live-label">Live</span>
                {liveLine}
              </p>
            ) : null}
          </div>
        </section>

        <section className="panel flags-panel">
          <h2>Fact checks</h2>
          <div className="scroll-box">
            {flags.length === 0 ? (
              <p className="muted">
                Wrong or misleading claims trigger a card here and a spoken call-out
                if enabled.
              </p>
            ) : null}
            <ul className="flags">
              {flags.map((f) => (
                <li key={f.id} className={verdictClass(f.verdict)}>
                  <div className="flag-head">
                    <span className={`badge ${verdictClass(f.verdict)}`}>
                      {f.verdict}
                    </span>
                    <span className="flag-who">{f.speakerName}</span>
                  </div>
                  <p className="flag-headline">{f.headline}</p>
                  {(f.verdict === 'incorrect' ||
                    f.verdict === 'misleading' ||
                    f.correction) &&
                  f.correction ? (
                    <div className="correction">
                      <span className="label">Better supported</span>
                      <p>{f.correction}</p>
                    </div>
                  ) : null}
                  {f.caveats ? <p className="caveats">{f.caveats}</p> : null}
                  {f.sources.length ? (
                    <ul className="sources">
                      {f.sources.map((s, si) => (
                        <li key={`${f.id}-src-${si}-${s.url}`}>
                          <a href={s.url} target="_blank" rel="noreferrer">
                            {s.title}
                          </a>
                        </li>
                      ))}
                    </ul>
                  ) : null}
                </li>
              ))}
            </ul>
          </div>
        </section>
      </div>

      <footer className="footer-note">
        <p>
          Set <code>OPENAI_API_KEY</code> in <code>.env</code> and restart{' '}
          <code>npm run dev</code>. Add <code>DEEPGRAM_API_KEY</code> for automatic
          speaker separation on one microphone; without it, the app guesses the
          speaker from pauses between phrases. Optional <code>TAVILY_API_KEY</code>{' '}
          adds web snippets. Use the Vite dev or preview server so API routes exist. If
          Deepgram uses relaxed TLS in Vite dev by default; use{' '}
          <code>TRUTH_LENS_STRICT_SSL=1</code> in <code>.env.local</code> if you need
          full verification (then add <code>NODE_EXTRA_CA_CERTS</code> if a proxy
          breaks the chain).
        </p>
      </footer>
    </div>
  )
}
