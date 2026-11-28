import { useEffect, useState } from 'react'
import { useParams, useNavigate, Link, useSearchParams } from 'react-router-dom'
import { useApp } from '../../context/AppContext'
import { OrderStatusBadge } from './ClientHomePage'

const STEPS = ['Novo', 'Aceito', 'Preparando', 'Pronto para retirada', 'Retirado'] as const

const STEP_ICONS: Record<typeof STEPS[number], number> = {
  'Novo': 1,
  'Aceito': 2,
  'Preparando': 3,
  'Pronto para retirada': 4,
  'Retirado': 5,
}

const STEP_LABELS = {
  'Novo': 'Pedido recebido',
  'Aceito': 'Pedido aceito',
  'Preparando': 'Em preparo',
  'Pronto para retirada': 'Pronto para retirada!',
  'Retirado': 'Pedido retirado',
}

export default function OrderTrackingPage() {
  const { id } = useParams<{ id: string }>()
  const { getOrderById, addReview, getFoodTruckReviews, syncOrderPayment, cancelOrder, refreshOrders, ready } = useApp()
  const navigate = useNavigate()
  const [params, setParams] = useSearchParams()

  const order = getOrderById(id!)
  const [showReview, setShowReview] = useState(false)
  const [rating, setRating] = useState(5)
  const [comment, setComment] = useState('')
  const [reviewed, setReviewed] = useState(false)
  const [checking, setChecking] = useState(false)

  // Voltando do checkout do gateway: consulta o pagamento na hora (sem esperar o webhook)
  useEffect(() => {
    if (!id) return
    if (params.get('pagamento') === 'retorno') {
      setChecking(true)
      syncOrderPayment(id).finally(() => {
        setChecking(false)
        params.delete('pagamento')
        setParams(params, { replace: true })
      })
    } else if (ready && !order) {
      refreshOrders()
    }
  }, [id, ready])

  if (!order && (!ready || checking)) {
    return (
      <div className="max-w-xl mx-auto px-4 py-20 text-center">
        <div className="w-8 h-8 mx-auto mb-3 rounded-full border-2 animate-spin" style={{ borderColor: 'var(--border)', borderTopColor: 'var(--primary)' }} />
        <p className="text-sm" style={{ color: 'var(--text-muted)' }}>Carregando pedido...</p>
      </div>
    )
  }

  if (!order) {
    return (
      <div className="max-w-xl mx-auto px-4 py-20 text-center">
        <p style={{ color: 'var(--text-muted)' }}>Pedido não encontrado.</p>
        <Link to="/client/orders" className="text-sm font-medium" style={{ color: 'var(--primary)' }}>Ver pedidos</Link>
      </div>
    )
  }

  const currentStepIdx = STEPS.indexOf(order.status as typeof STEPS[number])
  const alreadyReviewed = getFoodTruckReviews(order.foodTruckId).some(r => r.orderId === order.id)

  const handleReview = async () => {
    const res = await addReview(order.foodTruckId, order.id, rating, comment)
    if (res.ok) setReviewed(true)
    setShowReview(false)
  }

  const awaitingPayment = order.status === 'Aguardando pagamento'
  const closed = order.status === 'Recusado' || order.status === 'Cancelado'
  const canCancel = order.status === 'Aguardando pagamento' || order.status === 'Novo'

  const handleCheckPayment = async () => {
    setChecking(true)
    await syncOrderPayment(order.id)
    setChecking(false)
  }

  const handleCancel = async () => {
    if (!window.confirm('Cancelar este pedido?')) return
    await cancelOrder(order.id)
  }

  return (
    <div className="max-w-xl mx-auto px-4 sm:px-6 py-8">
      <div className="flex items-center gap-3 mb-6">
        <button onClick={() => navigate('/client/orders')} className="w-8 h-8 rounded-lg flex items-center justify-center" style={{ background: 'var(--surface)' }}>
          <svg width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2.5" viewBox="0 0 24 24"><path d="m15 18-6-6 6-6" /></svg>
        </button>
        <div>
          <h1 className="app-page-title text-xl font-black" style={{ fontFamily: 'Plus Jakarta Sans, sans-serif', color: 'var(--text)' }}>
            Pedido #{order.id.slice(-6).toUpperCase()}
          </h1>
          <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
            {new Date(order.createdAt).toLocaleDateString('pt-BR', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })}
          </p>
        </div>
      </div>

      {/* FT info */}
      <div className="app-panel p-4 rounded-xl mb-6 flex items-center justify-between" style={{ background: 'var(--app-panel, var(--card))', border: '1px solid var(--border)' }}>
        <div>
          <p className="text-sm font-semibold" style={{ color: 'var(--text)' }}>{order.foodTruckName}</p>
          <p className="text-xs mt-0.5" style={{ color: 'var(--text-muted)' }}>Retirada no local</p>
        </div>
        <OrderStatusBadge status={order.status} />
      </div>

      {/* Pagamento pendente */}
      {awaitingPayment && (
        <div className="p-4 rounded-xl mb-6" style={{ background: 'var(--warning-soft)', border: '1px solid var(--border)' }}>
          <p className="text-sm font-bold mb-1" style={{ color: 'var(--text)' }}>Aguardando pagamento</p>
          <p className="text-xs mb-3" style={{ color: 'var(--text-muted)' }}>
            O pedido vai para a cozinha assim que o {order.paymentProvider || 'gateway'} confirmar o pagamento
            {order.paymentStatus === 'RECUSADO' ? '. O último pagamento foi recusado — tente novamente.' : '.'}
          </p>
          <div className="flex flex-wrap gap-2">
            {order.checkoutUrl && (
              <a href={order.checkoutUrl} className="px-4 py-2 rounded-lg text-sm font-bold text-white" style={{ background: 'var(--app-action, var(--primary))' }}>Pagar agora</a>
            )}
            <button onClick={handleCheckPayment} disabled={checking} className="px-4 py-2 rounded-lg text-sm font-medium disabled:opacity-50" style={{ background: 'var(--card)', color: 'var(--text)', border: '1px solid var(--border)' }}>
              {checking ? 'Verificando...' : 'Já paguei — atualizar'}
            </button>
          </div>
        </div>
      )}

      {/* Recusado / cancelado */}
      {closed && (
        <div className="p-4 rounded-xl mb-6" style={{ background: 'var(--error-soft)', border: '1px solid var(--border)' }}>
          <p className="text-sm font-bold" style={{ color: 'var(--error)' }}>
            {order.status === 'Recusado' ? `Pedido recusado por ${order.foodTruckName}` : 'Pedido cancelado'}
          </p>
          {order.refusalReason && <p className="text-xs mt-1" style={{ color: 'var(--text)' }}>Motivo: {order.refusalReason}</p>}
          {(order.paymentStatus === 'ESTORNADO' || order.paymentStatus === 'ESTORNO_PENDENTE') && (
            <p className="text-xs mt-1" style={{ color: 'var(--text-muted)' }}>
              {order.paymentStatus === 'ESTORNADO' ? 'O valor pago foi estornado.' : 'O estorno do valor pago está em processamento.'}
            </p>
          )}
        </div>
      )}

      {/* Timeline */}
      {!awaitingPayment && !closed && (
      <div className="mb-6">
        <p className="text-sm font-bold mb-4" style={{ color: 'var(--text)' }}>Acompanhe seu pedido</p>
        <div className="space-y-0">
          {STEPS.map((step, i) => {
            const done = i < currentStepIdx
            const current = i === currentStepIdx
            const upcoming = i > currentStepIdx
            return (
              <div key={step} className="flex gap-3">
                {/* Indicator */}
                <div className="flex flex-col items-center">
                  <div
                    className="w-8 h-8 rounded-full flex items-center justify-center text-sm font-bold flex-shrink-0 transition-all"
                    style={{
                      background: done ? 'var(--success)' : current ? 'var(--primary)' : 'var(--surface)',
                      color: done || current ? 'white' : 'var(--text-muted)',
                      border: upcoming ? '2px solid var(--border)' : 'none',
                    }}
                  >
                    {done ? '✓' : STEP_ICONS[step]}
                  </div>
                  {i < STEPS.length - 1 && (
                    <div className="w-0.5 h-6 mt-1" style={{ background: done ? 'var(--success)' : 'var(--border)' }} />
                  )}
                </div>
                {/* Label */}
                <div className="pb-6 pt-1">
                  <p className={`text-sm font-semibold ${upcoming ? 'opacity-40' : ''}`} style={{ color: current ? 'var(--primary)' : 'var(--text)' }}>
                    {STEP_LABELS[step]}
                  </p>
                  {current && step === 'Pronto para retirada' && (
                    <p className="text-xs mt-0.5 font-medium" style={{ color: 'var(--success)' }}>
                      Dirija-se ao food truck para retirar!
                    </p>
                  )}
                </div>
              </div>
            )
          })}
        </div>
      </div>

      )}

      {/* Items */}
      <div className="rounded-xl overflow-hidden mb-5" style={{ border: '1px solid var(--border)' }}>
        <div className="px-4 py-3 border-b" style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}>
          <p className="text-sm font-semibold" style={{ color: 'var(--text)' }}>Itens do pedido</p>
        </div>
 {order.items.map((item, idx) => (
          <div key={item.itemId ?? `${item.productId}-${idx}`} className="flex justify-between px-4 py-3 border-b text-sm" style={{ background: 'var(--card)', borderColor: 'var(--border)', color: 'var(--text)' }}>
            <span>
              {item.quantity}x {item.name}
              {item.addons.length > 0 && <span className="block text-xs" style={{ color: 'var(--text-muted)' }}>+ {item.addons.map(a => a.name).join(', ')}</span>}
            </span>
            <span className="font-medium">R$ {(item.finalPrice * item.quantity).toFixed(2).replace('.', ',')}</span>
          </div>
        ))}
        <div className="flex justify-between px-4 py-3" style={{ background: 'var(--card)' }}>
          <span className="text-sm font-bold" style={{ color: 'var(--text)' }}>Total</span>
          <span className="text-sm font-bold" style={{ color: 'var(--primary)' }}>R$ {order.total.toFixed(2).replace('.', ',')}</span>
        </div>
      </div>

      {/* Payment */}
      <div className="flex justify-between text-sm px-4 py-3 rounded-xl mb-5" style={{ background: 'var(--surface)', color: 'var(--text-muted)' }}>
        <span>Pagamento</span>
        <span style={{ color: 'var(--text)' }}>{order.paymentMethod}</span>
      </div>

      {canCancel && (
        <button onClick={handleCancel} className="w-full py-2.5 mb-3 rounded-xl text-sm font-medium" style={{ background: 'var(--surface)', color: 'var(--error)', border: '1px solid var(--border)' }}>
          Cancelar pedido
        </button>
      )}

      {/* Review */}
      {order.status === 'Retirado' && !alreadyReviewed && !reviewed && (
        <button
          onClick={() => setShowReview(true)}
          className="w-full py-3 rounded-xl text-sm font-bold transition-all hover:opacity-90"
          style={{ background: 'var(--primary-soft)', color: 'var(--primary-dark)', border: '1.5px solid var(--primary)' }}
        >
          Avaliar {order.foodTruckName}
        </button>
      )}
      {reviewed && (
        <div className="p-4 rounded-xl text-center text-sm font-medium" style={{ background: 'var(--success-soft)', color: 'var(--success)' }}>
          ✓ Avaliação enviada! Obrigado pelo feedback.
        </div>
      )}

      {/* Review modal */}
      {showReview && (
        <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-4" style={{ background: 'rgba(0,0,0,0.5)' }}>
          <div className="app-panel w-full max-w-sm rounded-2xl p-6" style={{ background: 'var(--app-panel, var(--card))', boxShadow: 'var(--shadow-lg)' }}>
            <h3 className="text-base font-bold mb-1" style={{ color: 'var(--text)' }}>Avaliar {order.foodTruckName}</h3>
            <p className="text-xs mb-4" style={{ color: 'var(--text-muted)' }}>Como foi sua experiência?</p>
            <div className="flex gap-2 justify-center mb-4">
              {[1, 2, 3, 4, 5].map(s => (
                <button key={s} onClick={() => setRating(s)}>
                  <svg width="32" height="32" viewBox="0 0 24 24" fill={s <= rating ? '#F59E0B' : 'none'} stroke="#F59E0B" strokeWidth="2">
                    <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" />
                  </svg>
                </button>
              ))}
            </div>
            <textarea
              value={comment}
              onChange={e => setComment(e.target.value)}
              placeholder="Comentário (opcional)"
              rows={3}
              className="w-full px-3 py-2 rounded-xl text-sm outline-none mb-4"
              style={{ background: 'var(--surface)', border: '1.5px solid var(--border)', color: 'var(--text)', resize: 'none' }}
            />
            <div className="flex gap-3">
              <button onClick={() => setShowReview(false)} className="flex-1 py-2.5 rounded-xl text-sm" style={{ background: 'var(--surface)', color: 'var(--text)' }}>Cancelar</button>
              <button onClick={handleReview} className="flex-1 py-2.5 rounded-xl text-sm font-bold text-white" style={{ background: 'var(--app-action, var(--primary))' }}>Enviar</button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
