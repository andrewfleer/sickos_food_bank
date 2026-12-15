import { useEffect, useRef } from 'react'

type TurnstileRenderOptions = {
  sitekey: string
  theme: 'light' | 'dark' | 'auto'
  action: string
  callback: (token: string) => void
  'expired-callback': () => void
  'error-callback': () => void
}

declare global {
  interface Window {
    turnstile?: {
      ready: (callback: () => void) => void
      render: (container: HTMLElement, options: TurnstileRenderOptions) => string
      remove: (widgetId: string) => void
    }
  }
}

type TurnstileWidgetProps = {
  siteKey: string
  onToken: (token: string | null) => void
  onError: () => void
}

export function TurnstileWidget({ siteKey, onToken, onError }: TurnstileWidgetProps) {
  const containerRef = useRef<HTMLDivElement>(null)
  const tokenHandler = useRef(onToken)
  const errorHandler = useRef(onError)

  tokenHandler.current = onToken
  errorHandler.current = onError

  useEffect(() => {
    const container = containerRef.current
    if (!container) return

    let active = true
    let widgetId: string | undefined
    let script = document.querySelector<HTMLScriptElement>('#cloudflare-turnstile-script')

    const renderWidget = () => {
      const turnstile = window.turnstile
      if (!active || !turnstile || widgetId) return
      widgetId = turnstile.render(container, {
        sitekey: siteKey,
        theme: 'light',
        action: 'receipt_submit',
        callback: (token) => tokenHandler.current(token),
        'expired-callback': () => tokenHandler.current(null),
        'error-callback': () => {
          tokenHandler.current(null)
          errorHandler.current()
        },
      })
    }

    const handleLoad = () => {
      if (script) script.dataset.loaded = 'true'
      renderWidget()
    }

    const handleError = () => errorHandler.current()

    if (window.turnstile) {
      renderWidget()
    } else {
      if (!script) {
        script = document.createElement('script')
        script.id = 'cloudflare-turnstile-script'
        script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit'
        script.async = true
        script.defer = true
      }
      script.addEventListener('load', handleLoad)
      script.addEventListener('error', handleError)
      if (script.dataset.loaded === 'true') renderWidget()
      else if (!script.isConnected) document.head.append(script)
    }

    return () => {
      active = false
      script?.removeEventListener('load', handleLoad)
      script?.removeEventListener('error', handleError)
      if (widgetId && window.turnstile) window.turnstile.remove(widgetId)
    }
  }, [siteKey])

  return <div ref={containerRef} className="min-h-[65px]" aria-label="Cloudflare Turnstile verification" />
}