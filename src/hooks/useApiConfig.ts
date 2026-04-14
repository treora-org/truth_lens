import { useEffect, useState } from 'react'

export type FactCheckProvider = 'groq' | 'openai' | 'none'

export type ApiConfigState =
  | { status: 'loading' }
  | {
      status: 'ready'
      hasDeepgram: boolean
      hasOpenai: boolean
      hasGroq: boolean
      factCheckProvider: FactCheckProvider
      checkedDir: string
      dotEnvFound: boolean
      dotEnvLocalFound: boolean
    }

export function useApiConfig(): ApiConfigState {
  const [state, setState] = useState<ApiConfigState>({ status: 'loading' })

  useEffect(() => {
    let cancelled = false
    const load = () =>
      fetch('/api/config', { cache: 'no-store' })
        .then((r) => r.json())
        .then(
          (d: {
            hasDeepgram?: boolean
            hasOpenai?: boolean
            hasGroq?: boolean
            factCheckProvider?: string
            checkedDir?: string
            dotEnvFound?: boolean
            dotEnvLocalFound?: boolean
          }) => {
            if (cancelled) return
            const p = d.factCheckProvider
            const factCheckProvider: FactCheckProvider =
              p === 'groq' || p === 'openai' || p === 'none' ? p : 'none'
            setState({
              status: 'ready',
              hasDeepgram: !!d.hasDeepgram,
              hasOpenai: !!d.hasOpenai,
              hasGroq: !!d.hasGroq,
              factCheckProvider,
              checkedDir: String(d.checkedDir ?? ''),
              dotEnvFound: !!d.dotEnvFound,
              dotEnvLocalFound: !!d.dotEnvLocalFound,
            })
          },
        )
        .catch(() => {
          if (cancelled) return
          setState({
            status: 'ready',
            hasDeepgram: false,
            hasOpenai: false,
            hasGroq: false,
            factCheckProvider: 'none',
            checkedDir: '',
            dotEnvFound: false,
            dotEnvLocalFound: false,
          })
        })

    load()
    const onFocus = () => load()
    window.addEventListener('focus', onFocus)
    return () => {
      cancelled = true
      window.removeEventListener('focus', onFocus)
    }
  }, [])

  return state
}
