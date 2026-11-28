/**
 * Persistência LOCAL apenas de preferências de interface.
 * Todos os dados de negócio (usuários, trucks, produtos, pedidos, estoque...)
 * agora vêm da API e ficam no MySQL — ver src/lib/api.ts.
 *
 * Continuam no navegador, por serem do próprio dispositivo:
 *  - tema claro/escuro
 *  - carrinho em montagem (vira pedido no backend ao finalizar)
 *  - item pendente de adicionar ao carrinho enquanto o cliente faz login
 */
import type { Cart, CartItem } from './types'

const KEY = {
  theme: 'cf_theme',
  cart: 'cf_cart',
  pendingCartAdd: 'cf_pending_cart_add',
}

// Chaves do protótipo antigo (dados que agora estão no banco)
const LEGACY_KEYS = [
  'cf_seeded', 'cf_users', 'cf_food_trucks', 'cf_products', 'cf_inventory', 'cf_orders', 'cf_favorites',
  'cf_reviews', 'cf_promotions', 'cf_restocks', 'cf_audit_logs', 'cf_feedback', 'cf_inventory_batches',
  'cf_disposals', 'cf_current_user_id',
]

function load<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key)
    return raw ? JSON.parse(raw) : fallback
  } catch {
    return fallback
  }
}

function save(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value))
  } catch { /* */ }
}

/** Remove os dados simulados do protótipo (inclusive senhas em texto puro). */
export function clearLegacyData() {
  try { LEGACY_KEYS.forEach(k => localStorage.removeItem(k)) } catch { /* */ }
}

export const emptyCart: Cart = { foodTruckId: null, foodTruckName: '', items: [], notes: '' }

export const storage = {
  getTheme: () => load<'light' | 'dark'>(KEY.theme, 'light'),
  setTheme: (t: 'light' | 'dark') => save(KEY.theme, t),

  getCart: () => load<Cart>(KEY.cart, emptyCart),
  saveCart: (cart: Cart) => save(KEY.cart, cart),

  getPendingCartAdd: () => load<{ item: CartItem; ftId: string; ftName: string } | null>(KEY.pendingCartAdd, null),
  savePendingCartAdd: (data: { item: CartItem; ftId: string; ftName: string }) => save(KEY.pendingCartAdd, data),
  clearPendingCartAdd: () => { try { localStorage.removeItem(KEY.pendingCartAdd) } catch { /* */ } },
}

/** Id temporário para itens do formulário/carrinho (o id definitivo vem do banco). */
export function uid() {
  return 'tmp-' + Math.random().toString(36).slice(2) + Date.now().toString(36)
}
