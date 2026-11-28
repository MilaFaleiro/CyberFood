import { useEffect } from 'react'
import { useApp } from '../context/AppContext'

/** Aviso flutuante com o resultado das ações (erros da API, confirmações). */
export default function Toast() {
  const { notice, dismissNotice } = useApp()

  useEffect(() => {
    if (!notice) return
    const t = setTimeout(dismissNotice, notice.type === 'error' ? 6000 : 3500)
    return () => clearTimeout(t)
  }, [notice?.id])

  if (!notice) return null
  const palette = {
    error: { bg: 'var(--error-soft)', color: 'var(--error)' },
    success: { bg: 'var(--success-soft)', color: 'var(--success)' },
    info: { bg: 'var(--surface)', color: 'var(--text)' },
  }[notice.type]

  return (
    <div className="fixed bottom-4 left-1/2 -translate-x-1/2 z-[60] w-[calc(100%-2rem)] max-w-md" role="status" aria-live="polite">
      <div
        className="flex items-start gap-3 px-4 py-3 rounded-xl text-sm font-medium"
        style={{ background: palette.bg, color: palette.color, border: '1px solid var(--border)', boxShadow: 'var(--shadow-lg)' }}
      >
        <span className="flex-1">{notice.message}</span>
        <button onClick={dismissNotice} aria-label="Fechar aviso" className="opacity-70 hover:opacity-100">✕</button>
      </div>
    </div>
  )
}
