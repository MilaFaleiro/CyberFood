import { useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { useApp } from '../context/AppContext'
import { validatePassword } from '../lib/validators'

/** Página aberta pelo link de recuperação de senha enviado por e-mail (via n8n). */
export default function ResetPasswordPage() {
  const [params] = useSearchParams()
  const token = params.get('token') ?? ''
  const { resetPassword, openAuthModal } = useApp()
  const navigate = useNavigate()
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [error, setError] = useState('')
  const [done, setDone] = useState(false)
  const [loading, setLoading] = useState(false)

  const inputStyle = { background: 'var(--surface)', border: '1.5px solid var(--border)', color: 'var(--text)' }

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    setError('')
    const pwErr = validatePassword(password)
    if (pwErr) { setError(pwErr); return }
    if (password !== confirm) { setError('As senhas não coincidem.'); return }
    setLoading(true)
    const res = await resetPassword(token, password)
    setLoading(false)
    if (!res.ok) { setError(res.error); return }
    setDone(true)
  }

  return (
    <div className="max-w-md mx-auto px-4 py-16">
      <div className="app-panel rounded-2xl p-6" style={{ background: 'var(--app-panel, var(--card))', border: '1px solid var(--border)', boxShadow: 'var(--shadow-sm)' }}>
        <h1 className="app-page-title text-xl font-black mb-1" style={{ fontFamily: 'Plus Jakarta Sans, sans-serif', color: 'var(--text)' }}>Redefinir senha</h1>
        {!token ? (
          <p className="text-sm mt-3" style={{ color: 'var(--text-muted)' }}>
            Link inválido. Solicite um novo em “Esqueci minha senha”. <Link to="/" style={{ color: 'var(--primary)' }}>Voltar</Link>
          </p>
        ) : done ? (
          <div className="mt-4">
            <p className="text-sm mb-4" style={{ color: 'var(--success)' }}>Senha alterada com sucesso.</p>
            <button
              onClick={() => { navigate('/'); openAuthModal('login') }}
              className="w-full py-3 rounded-xl text-sm font-bold text-white" style={{ background: 'var(--app-action, var(--primary))' }}
            >Entrar</button>
          </div>
        ) : (
          <form onSubmit={submit} className="space-y-3 mt-4">
            {error && <div className="px-4 py-3 rounded-xl text-sm font-medium" style={{ background: 'var(--error-soft)', color: 'var(--error)' }}>{error}</div>}
            <input type="password" required value={password} onChange={e => setPassword(e.target.value)} placeholder="Nova senha (mín. 8 caracteres)"
              className="w-full px-4 py-2.5 rounded-xl text-sm outline-none" style={inputStyle} />
            <input type="password" required value={confirm} onChange={e => setConfirm(e.target.value)} placeholder="Confirmar nova senha"
              className="w-full px-4 py-2.5 rounded-xl text-sm outline-none" style={inputStyle} />
            <button type="submit" disabled={loading} className="w-full py-3 rounded-xl text-sm font-bold text-white disabled:opacity-50" style={{ background: 'var(--app-action, var(--primary))' }}>
              {loading ? 'Salvando...' : 'Salvar nova senha'}
            </button>
          </form>
        )}
      </div>
    </div>
  )
}
