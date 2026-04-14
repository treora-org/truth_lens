# Truth Lens

Truth Lens is a small React app for **live debates**: it listens to audio, turns speech into **checkable claims**, runs them through a **fact-check** API, and shows results (with optional **spoken call-outs** when a claim looks wrong or misleading).

It is built with **React 19**, **TypeScript**, and **Vite 8**. A custom Vite plugin (`plugins/truthLensApi.ts`) adds lightweight **dev/preview** API routes so keys stay on the server and the browser only talks to `/api/...`.

## What it does

- **Fact-checking** — Claims are sent to **Groq** (default when `GROQ_API_KEY` is set) or **OpenAI** (`OPENAI_API_KEY`). You can force one provider with `FACT_CHECK_PROVIDER=groq` or `openai`.
- **Optional web context** — If `TAVILY_API_KEY` is set, the server can pull short search snippets to ground the model’s answer.
- **Transcription & speakers**
  - **With `DEEPGRAM_API_KEY`** — Short PCM/WAV chunks from the mic go to Deepgram with **diarization**, so speaker labels come from the cloud.
  - **Without Deepgram** — The app uses the **browser speech** pipeline where available (e.g. Chrome/Edge) and **pause-based** turn-taking (~2.2s silence flips the inferred debater). Same person with long pauses can be mislabeled.
- **UI** — Debater names, start/stop, live transcript, fact-check cards, and a “Test fact-check” button for a canned sample claim.

## Requirements

- **Node.js** (current LTS is fine) and npm
- A **Groq** and/or **OpenAI** API key for fact-checking (required to start a session)
- **Deepgram** (optional) for diarized transcription on one microphone
- **Tavily** (optional) for web snippets in fact-checks

Use **`npm run dev`** or **`npm run preview`** so the Vite middleware serves `/api/config`, `/api/fact-check`, and `/api/transcribe`. Opening the built `dist/` as a static folder alone will **not** expose those routes.

## Setup

1. Clone the repo and install dependencies:

   ```bash
   npm install
   ```

2. Copy the example env file and fill in keys (real files next to `package.json`; not only `.env.example`):

   ```bash
   cp .env.example .env.local
   ```

3. Start the dev server:

   ```bash
   npm run dev
   ```

4. Open the URL Vite prints (usually `http://localhost:5173`), allow the microphone when prompted, enter debater names, then **Start debate**.

Restart the dev server after changing env files so the plugin reloads keys from disk.

## Environment variables

| Variable | Required | Purpose |
|----------|----------|---------|
| `GROQ_API_KEY` | One of Groq/OpenAI | Fact-check via Groq (preferred if both are set, unless overridden) |
| `OPENAI_API_KEY` | One of Groq/OpenAI | Fact-check via OpenAI (`gpt-4o-mini` for chat) |
| `FACT_CHECK_PROVIDER` | No | `groq` or `openai` — must match an available key |
| `GROQ_MODEL` | No | Groq model id (default: `llama-3.3-70b-versatile`) |
| `DEEPGRAM_API_KEY` | No | Cloud transcription + speaker diarization |
| `TAVILY_API_KEY` | No | Optional web search context for fact-checks |
| `TRUTH_LENS_STRICT_SSL` | No | Set to `1` to force strict TLS in development (useful behind corporate inspection; may need `NODE_EXTRA_CA_CERTS`) |
| `TRUTH_LENS_INSECURE_SSL` | No | In dev, `0` forces verify; in production/preview, `1` relaxes verification (avoid unless you must) |

Vite loads `.env`, `.env.local`, and mode-specific variants from the project root the same way as the plugin.

## Scripts

| Command | Description |
|---------|-------------|
| `npm run dev` | Dev server with HMR and API middleware |
| `npm run build` | Typecheck + production build to `dist/` |
| `npm run preview` | Serve production build (includes API middleware) |
| `npm run lint` | ESLint |

## Limitations & notes

- Fact-check output is **LLM-assisted**, not a legal or journalistic verdict. Treat it as a **assistant signal**, especially for fast-moving or niche topics.
- **Pause-based** speaker mode is a heuristic; **Deepgram** is more reliable when both sides speak into one mic.
- API keys are read by the **Node** side of Vite; do not expose them in client-side env prefixes unless you intentionally redesign the app.

## License

Private project (`"private": true` in `package.json`). Add a license file if you intend to open-source it.
