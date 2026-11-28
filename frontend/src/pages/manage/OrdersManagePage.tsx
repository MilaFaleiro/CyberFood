import { useState } from 'react'
import { useApp } from '../../context/AppContext'
import type { OrderStatus, Order } from '../../lib/types'

const COLUMNS: { status: OrderStatus; label: string; color: string; bg: string }[] = [
  { status: 'Novo', label: 'NOVOS', color: 'var(--warning)', bg: 'var(--warning-soft)' },
  { status: 'Aceito', label: 'ACEITOS', color: '#2563EB', bg: '#EFF6FF' },
  { status: 'Preparando', label: 'EM PREPARO', color: '#CA8A04', bg: '#FEF9C3' },
  { status: 'Pronto para retirada', label: 'PRONTOS', color: 'var(--success)', bg: 'var(--success-soft)' },
  { status: 'Retirado', label: 'RETIRADOS', color: 'var(--text-muted)', bg: 'var(--surface)' },
]

const NEXT_STATUS: Record<OrderStatus, OrderStatus | null> = {
  'Novo': 'Aceito',
  'Aceito': 'Preparando',
  'Preparando': 'Pronto para retirada',
  'Pronto para retirada': 'Retirado',
  'Retirado': null,
  'Aguardando pagamento': null,
  'Recusado': null,
  'Cancelado': null,
}

const REFUSAL_REASONS = ['Item em falta', 'Fora do horário de preparo', 'Food truck lotado', 'Problema no equipamento']

const ACTION_LABELS: Partial<Record<OrderStatus, string>> = {
  'Novo': 'Aceitar',
  'Aceito': 'Iniciar preparo',
  'Preparando': 'Marcar como pronto',
  'Pronto para retirada': 'Confirmar retirada',
}

function OrderCard({ order }: { order: Order }) {
  const { updateOrderStatus, refuseOrder } = useApp()
  const nextStatus = NEXT_STATUS[order.status]
  const actionLabel = ACTION_LABELS[order.status]
  const [busy, setBusy] = useState(false)
  const [refusing, setRefusing] = useState(false)
  const [reason, setReason] = useState('')

  const advance = async () => {
    if (!nextStatus) return
    setBusy(true)
    await updateOrderStatus(order.id, nextStatus)
    setBusy(false)
  }

  const confirmRefuse = async () => {
    if (reason.trim().length < 3) return
    setBusy(true)
    const res = await refuseOrder(order.id, reason.trim())
    setBusy(false)
    if (res.ok) setRefusing(false)
  }

  return (
    <div className="app-panel rounded-xl p-3 mb-2" style={{ background: 'var(--app-panel, var(--card))', border: '1px solid var(--border)', boxShadow: 'var(--shadow-sm)' }}>
      <div className="flex items-center justify-between mb-2">
        <span className="text-xs font-bold font-mono" style={{ color: 'var(--text-muted)' }}>
          #{order.id.slice(-6).toUpperCase()}
        </span>
        <span className="text-xs" style={{ color: 'var(--text-muted)' }}>
          {new Date(order.createdAt).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}
        </span>
      </div>
      <p className="text-sm font-semibold mb-1" style={{ color: 'var(--text)' }}>{order.clientName}</p>
      <div className="mb-2">
        {order.items.map((item, idx) => (
          <p key={item.itemId ?? `${item.productId}-${idx}`} className="text-xs" style={{ color: 'var(--text-muted)' }}>
            {item.quantity}x {item.name}{item.addons.length > 0 ? ` (+ ${item.addons.map(a => a.name).join(', ')})` : ''}
          </p>
        ))}
        {order.notes && <p className="text-xs mt-1 italic" style={{ color: 'var(--text)' }}>Obs.: {order.notes}</p>}
      </div>
      <div className="flex items-center justify-between">
        <span className="text-sm font-bold" style={{ color: 'var(--primary)' }}>
          R$ {order.total.toFixed(2).replace('.', ',')}
        </span>
        <span className="text-xs" style={{ color: 'var(--text-muted)' }}>
          {order.paymentMethod}{order.paymentStatus === 'APROVADO' ? ' · pago' : ''}
        </span>
      </div>
      {nextStatus && actionLabel && !refusing && (
        <button
          onClick={advance}
          disabled={busy}
          className="w-full mt-2 py-1.5 rounded-lg text-xs font-bold transition-all hover:opacity-90 disabled:opacity-50"
          style={{ background: 'var(--app-action, var(--primary))', color: 'white' }}
        >
          {busy ? 'Salvando...' : actionLabel}
        </button>
      )}
      {order.status === 'Novo' && !refusing && (
        <button
          onClick={() => setRefusing(true)}
          disabled={busy}
          className="w-full mt-1.5 py-1.5 rounded-lg text-xs font-bold transition-all hover:opacity-90"
          style={{ background: 'var(--error-soft)', color: 'var(--error)' }}
        >
          Recusar
        </button>
      )}
      {refusing && (
        <div className="mt-2 space-y-1.5">
          <p className="text-xs font-semibold" style={{ color: 'var(--text)' }}>Motivo da recusa (o cliente será avisado):</p>
          <div className="flex flex-wrap gap-1">
            {REFUSAL_REASONS.map(r => (
              <button key={r} type="button" onClick={() => setReason(r)} className="px-2 py-0.5 rounded-full text-[11px]"
                style={{ background: reason === r ? 'var(--primary)' : 'var(--surface)', color: reason === r ? 'white' : 'var(--text-muted)' }}>
                {r}
              </button>
            ))}
          </div>
          <input value={reason} onChange={e => setReason(e.target.value)} maxLength={255} placeholder="Ou escreva o motivo"
            className="w-full px-2 py-1.5 rounded-lg text-xs outline-none" style={{ background: 'var(--surface)', border: '1px solid var(--border)', color: 'var(--text)' }} />
          <div className="flex gap-1.5">
            <button onClick={() => { setRefusing(false); setReason('') }} className="flex-1 py-1.5 rounded-lg text-xs" style={{ background: 'var(--surface)', color: 'var(--text)' }}>Voltar</button>
            <button onClick={confirmRefuse} disabled={busy || reason.trim().length < 3} className="flex-1 py-1.5 rounded-lg text-xs font-bold text-white disabled:opacity-50" style={{ background: 'var(--error)' }}>
              {busy ? 'Recusando...' : 'Confirmar recusa'}
            </button>
          </div>
        </div>
      )}
    </div>
  )
}

export default function OrdersManagePage() {
  const { getMyFoodTruck, getFoodTruckOrders } = useApp()
  const ft = getMyFoodTruck()
  if (!ft) return null

  const allOrders = getFoodTruckOrders(ft.id).sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  const todayStr = new Date().toISOString().slice(0, 10)
  const closedToday = allOrders.filter(o => (o.status === 'Recusado' || o.status === 'Cancelado') && o.updatedAt.startsWith(todayStr))

  return (
    <div>
      <div className="flex items-center justify-between mb-6 gap-3 flex-wrap">
        <h1 className="app-page-title text-2xl font-black" style={{ fontFamily: 'Plus Jakarta Sans, sans-serif', color: 'var(--text)' }}>Pedidos</h1>
        {closedToday.length > 0 && (
          <span className="text-xs px-2.5 py-1 rounded-full" style={{ background: 'var(--error-soft)', color: 'var(--error)' }}>
            {closedToday.length} recusado{closedToday.length > 1 ? 's' : ''}/cancelado{closedToday.length > 1 ? 's' : ''} hoje
          </span>
        )}
      </div>

      {allOrders.length === 0 ? (
        <div className="text-center py-16">
          <h3 className="text-lg font-semibold mb-1" style={{ color: 'var(--text)' }}>Você ainda não recebeu pedidos</h3>
          <p className="text-sm" style={{ color: 'var(--text-muted)' }}>Os pedidos aparecerão aqui quando os clientes fizerem pedidos.</p>
        </div>
      ) : (
        <div className="manage-order-board">
          {COLUMNS.map(col => {
            const colOrders = allOrders.filter(o => o.status === col.status)
            return (
              <div key={col.status} className="manage-order-column">
                <div className="flex items-center gap-2 px-2 py-1.5 rounded-lg mb-3" style={{ background: col.bg }}>
                  <p className="text-xs font-black tracking-wider" style={{ color: col.color }}>{col.label}</p>
                  <span className="ml-auto w-5 h-5 rounded-full text-xs font-bold flex items-center justify-center" style={{ background: col.color, color: 'white' }}>
                    {colOrders.length}
                  </span>
                </div>
                {colOrders.map(order => <OrderCard key={order.id} order={order} />)}
                {colOrders.length === 0 && (
                  <div className="text-center py-4 text-xs rounded-xl" style={{ color: 'var(--text-muted)', background: 'var(--surface)', border: '1px dashed var(--border)' }}>
                    Nenhum pedido
                  </div>
                )}
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
