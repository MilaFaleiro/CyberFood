import { useState } from 'react'
import { useApp } from '../context/AppContext'
import type { FoodTruck, PaymentProvider } from '../lib/types'

type Provider = PaymentProvider

const PROVIDERS: { id: Provider; label: string; help: string }[] = [
  { id: 'MERCADO_PAGO', label: 'Mercado Pago', help: 'No painel em Suas integrações, abra o aplicativo e copie o Access Token do ambiente escolhido.' },
  { id: 'STRIPE', label: 'Stripe', help: 'Painel Stripe → Developers → API keys → Secret key. Esta conexão aceita cartão de crédito online.' },
  { id: 'PAGBANK', label: 'PagBank', help: 'Gere um token de integração no PagBank. Para testes, use o token da conta sandbox.' },
]

/**
 * Configuração da conta de pagamento do PRÓPRIO food truck (a mesma empresa
 * da maquininha). O cliente é redirecionado para a página de pagamento dela.
 * O token é enviado uma única vez ao backend, que o guarda cifrado.
 */
export default function PaymentGatewayCard({ ft }: { ft: FoodTruck }) {
  const { configurePaymentGateway, removePaymentGateway } = useApp()
  const current = ft.paymentGateway
  const [provider, setProvider] = useState<Provider>(current?.provider && current.provider !== 'SIMULADOR' ? current.provider : 'MERCADO_PAGO')
  const [environment, setEnvironment] = useState<'SANDBOX' | 'PRODUCAO'>(current?.environment ?? 'SANDBOX')
  const [accessToken, setAccessToken] = useState('')
  const [webhookSecret, setWebhookSecret] = useState('')
  const [saving, setSaving] = useState(false)
  const [webhookUrl, setWebhookUrl] = useState('')

  const inputStyle = { background: 'var(--surface)', border: '1.5px solid var(--border)', color: 'var(--text)' }
  const showSimulator = import.meta.env.DEV

  const save = async (p: Provider = provider) => {
    setSaving(true)
    const res = await configurePaymentGateway({
      provider: p, environment,
      accessToken: accessToken.trim() || undefined,
      webhookSecret: (p === 'MERCADO_PAGO' || p === 'STRIPE') && webhookSecret.trim() ? webhookSecret.trim() : undefined,
    })
    setSaving(false)
    if (res.ok && res.data) { setWebhookUrl(res.data.webhookUrl); setAccessToken(''); setWebhookSecret('') }
  }

  const demo = import.meta.env.VITE_CYBERFOOD_DEMO === 'true'
  const apiBase = (import.meta.env.VITE_API_URL || 'http://localhost:3333/api/v1').replace(/\/$/, '')
  const stripeWebhook = `${apiBase}/payments/webhooks/stripe/${ft.id}`

  return (
    <div className="app-panel max-w-lg mb-8 p-4 rounded-2xl" style={{ background: 'var(--app-panel, var(--card))', border: '1px solid var(--border)' }}>
      <h2 className="text-base font-bold mb-1" style={{ color: 'var(--text)' }}>Pagamento online (PIX e cartão)</h2>
      <p className="text-sm mb-3" style={{ color: 'var(--text-muted)' }}>
        Conecte a conta de pagamento do food truck. O cliente conclui o pagamento na página do provedor escolhido.
      </p>

      {current?.configured ? (
        <div className="mb-3 px-3 py-2 rounded-lg text-sm" style={{ background: 'var(--success-soft)', color: 'var(--success)' }}>
          ✓ Conectado: {ft.onlinePaymentProvider} ({current.environment === 'SANDBOX' ? 'modo teste' : 'produção'})
        </div>
      ) : (
        <div className="mb-3 px-3 py-2 rounded-lg text-sm" style={{ background: 'var(--warning-soft)', color: 'var(--warning)' }}>
          Configure um provedor para receber online. As opções na retirada funcionam com o PIX ou a maquininha que você já usa.
        </div>
      )}

      {demo && <p className="text-sm mb-3" style={{ color: 'var(--text-muted)' }}>Os pagamentos aqui são simulados. Na versão completa, é possível conectar Mercado Pago, PagBank ou Stripe (crédito online).</p>}
      {!demo && <>
      <div className="flex flex-wrap gap-2 mb-3">
        {PROVIDERS.map(p => (
          <button key={p.id} type="button" onClick={() => { setProvider(p.id); setAccessToken(''); setWebhookSecret(''); setWebhookUrl('') }} className="flex-1 py-2 rounded-xl text-sm font-medium"
            style={{ background: provider === p.id ? 'var(--primary)' : 'var(--surface)', color: provider === p.id ? 'white' : 'var(--text)', border: '1px solid var(--border)' }}>
            {p.label}
          </button>
        ))}
      </div>

      <label className="block text-sm font-medium mb-1.5" style={{ color: 'var(--text)' }}>{provider === 'STRIPE' ? 'Chave secreta do Stripe' : 'Access Token'}</label>
      <input type="password" autoComplete="off" value={accessToken} onChange={e => setAccessToken(e.target.value)}
        placeholder={current?.configured && current.provider === provider ? '•••••••• (deixe em branco para manter)' : 'Cole aqui o token da sua conta'}
        className="w-full px-3 py-2.5 rounded-xl text-sm outline-none mb-1" style={inputStyle} />
      <p className="text-xs mb-3" style={{ color: 'var(--text-muted)' }}>{PROVIDERS.find(p => p.id === provider)?.help}</p>

      {provider === 'STRIPE' && (
        <div className="mb-3 text-xs break-all" style={{ color: 'var(--text-muted)' }}>
          Cadastre <code>{stripeWebhook}</code> como destino de webhook no Stripe para o evento <code>checkout.session.completed</code>.
          Use o segredo de assinatura desse destino no campo abaixo.
        </div>
      )}
      {(provider === 'MERCADO_PAGO' || provider === 'STRIPE') && (
        <>
          <label className="block text-sm font-medium mb-1.5" style={{ color: 'var(--text)' }}>{provider === 'STRIPE' ? 'Segredo de assinatura do webhook' : 'Assinatura secreta do webhook (opcional)'}</label>
          <input type="password" autoComplete="off" value={webhookSecret} onChange={e => setWebhookSecret(e.target.value)}
            placeholder={current?.webhookSecretConfigured ? '•••••••• (configurada)' : provider === 'STRIPE' ? 'whsec_…' : 'Suas integrações → Webhooks → Assinatura secreta'}
            className="w-full px-3 py-2.5 rounded-xl text-sm outline-none mb-3" style={inputStyle} />
        </>
      )}

      <label className="block text-sm font-medium mb-1.5" style={{ color: 'var(--text)' }}>Ambiente</label>
      <select value={environment} onChange={e => setEnvironment(e.target.value as 'SANDBOX' | 'PRODUCAO')}
        className="w-full px-3 py-2.5 rounded-xl text-sm outline-none mb-4" style={inputStyle}>
        <option value="SANDBOX">Teste (sandbox) — nenhuma cobrança real</option>
        <option value="PRODUCAO">Produção — cobranças reais</option>
      </select>

      <div className="flex flex-wrap gap-2">
        <button type="button" onClick={() => save()} disabled={saving}
          className="px-5 py-2.5 rounded-xl text-sm font-bold text-white disabled:opacity-50" style={{ background: 'var(--app-action, var(--primary))' }}>
          {saving ? 'Validando...' : 'Salvar e validar'}
        </button>
        {showSimulator && (
          <button type="button" onClick={() => save('SIMULADOR')} disabled={saving}
            className="px-4 py-2.5 rounded-xl text-sm" style={{ background: 'var(--surface)', color: 'var(--text)', border: '1px solid var(--border)' }}>
            Usar simulador (dev)
          </button>
        )}
        {current?.provider && (
          <button type="button" onClick={() => removePaymentGateway()} disabled={saving}
            className="px-4 py-2.5 rounded-xl text-sm" style={{ background: 'var(--error-soft)', color: 'var(--error)' }}>
            Desconectar
          </button>
        )}
      </div>

      {webhookUrl && (
        <p className="text-xs mt-3 break-all" style={{ color: 'var(--text-muted)' }}>
          URL de notificação: <code>{webhookUrl}</code>
        </p>
      )}
      </>}
    </div>
  )
}
