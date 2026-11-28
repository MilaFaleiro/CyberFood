import React, { createContext, useContext, useReducer, useEffect, useCallback, useRef } from 'react'
import type {
  User, FoodTruck, Product, InventoryItem, Order, OrderStatus,
  Favorite, Review, Promotion, Restock, AuditLog, Feedback,
  Cart, CartItem, AuthModalState, AuthModalMode, AuditAction,
  PaymentMethod, SubscriptionPlan, InventoryBatch, DisposalRecord, OperatingHours,
} from '../lib/types'
import { storage, emptyCart, clearLegacyData } from '../lib/storage'
import { api, session, errorMessage, ApiError } from '../lib/api'

/**
 * Estado global da aplicação.
 * A interface pública foi mantida para preservar as páginas existentes; a
 * diferença é que os dados agora vêm da API (MySQL) e as ações são assíncronas.
 */

type Notice = { id: number; type: 'error' | 'success' | 'info'; message: string }
type Result<T = unknown> = { ok: true; data?: T } | { ok: false; error: string }

type AppState = {
  theme: 'light' | 'dark'
  ready: boolean
  currentUser: User | null
  users: User[]
  foodTrucks: FoodTruck[]
  products: Product[]
  inventory: InventoryItem[]
  orders: Order[]
  favorites: Favorite[]
  reviews: Review[]
  promotions: Promotion[]
  restocks: Restock[]
  auditLogs: AuditLog[]
  feedback: Feedback[]
  batches: InventoryBatch[]
  disposals: DisposalRecord[]
  cart: Cart
  authModal: AuthModalState
  notice: Notice | null
}

type Action =
  | { type: 'PATCH'; payload: Partial<AppState> }
  | { type: 'MERGE_TRUCK'; payload: FoodTruck }
  | { type: 'MERGE_ORDER'; payload: Order }
  | { type: 'SCOPED'; key: 'products' | 'promotions'; truckId: string; payload: any[] }

const closedModal: AuthModalState = { open: false, mode: 'login' }

const userScopedReset: Partial<AppState> = {
  currentUser: null, orders: [], favorites: [], inventory: [], restocks: [], auditLogs: [],
  feedback: [], batches: [], disposals: [],
}

function reducer(state: AppState, action: Action): AppState {
  switch (action.type) {
    case 'PATCH': return { ...state, ...action.payload }
    case 'MERGE_TRUCK': {
      const exists = state.foodTrucks.some(f => f.id === action.payload.id)
      return {
        ...state,
        foodTrucks: exists
          ? state.foodTrucks.map(f => (f.id === action.payload.id ? { ...f, ...action.payload } : f))
          : [...state.foodTrucks, action.payload],
      }
    }
    case 'MERGE_ORDER': {
      const exists = state.orders.some(o => o.id === action.payload.id)
      return {
        ...state,
        orders: exists ? state.orders.map(o => (o.id === action.payload.id ? action.payload : o)) : [action.payload, ...state.orders],
      }
    }
    case 'SCOPED': {
      // Substitui só os itens de um food truck (ex.: produtos completos do painel)
      const others = (state[action.key] as any[]).filter(x => x.foodTruckId !== action.truckId)
      return { ...state, [action.key]: [...others, ...action.payload] }
    }
    default: return state
  }
}

type ManagePart = 'truck' | 'products' | 'inventory' | 'orders' | 'batches' | 'restocks' | 'disposals' | 'promotions' | 'audit'

type AppContextValue = AppState & {
  toggleTheme: () => void
  login: (email: string, password: string) => Promise<{ ok: boolean; error?: string; user?: User }>
  logout: () => void
  registerClient: (name: string, email: string, password: string) => Promise<{ ok: boolean; error?: string }>
  registerFoodTruck: (ownerName: string, email: string, password: string, ftData: Partial<FoodTruck> & { cnpj: string }) => Promise<{ ok: boolean; error?: string }>
  requestPasswordReset: (email: string) => Promise<Result>
  resetPassword: (token: string, password: string) => Promise<Result>
  updateProfile: (data: { name: string; phone?: string }) => Promise<Result>
  changePassword: (currentPassword: string, newPassword: string) => Promise<Result>
  upgradePlan: (ftId: string, plan: SubscriptionPlan) => Promise<Result>
  openAuthModal: (mode: AuthModalMode, returnTo?: string) => void
  closeAuthModal: () => void
  addToCart: (item: CartItem, ftId: string, ftName: string) => 'added' | 'conflict'
  removeFromCart: (cartItemId: string) => void
  updateCartQty: (cartItemId: string, qty: number) => void
  updateCartNotes: (notes: string) => void
  clearCart: () => void
  placeOrder: (paymentMethod: PaymentMethod, couponCode?: string) => Promise<{ ok: true; order: Order; checkoutUrl: string | null } | { ok: false; error: string }>
  updateOrderStatus: (orderId: string, status: OrderStatus, reason?: string) => Promise<Result>
  refuseOrder: (orderId: string, reason: string) => Promise<Result>
  cancelOrder: (orderId: string) => Promise<Result>
  syncOrderPayment: (orderId: string) => Promise<Order | null>
  refreshOrders: () => Promise<void>
  toggleFavorite: (foodTruckId: string) => void
  isFavorite: (foodTruckId: string) => boolean
  addReview: (ftId: string, orderId: string, rating: number, comment: string) => Promise<Result>
  createProduct: (data: Omit<Product, 'id' | 'createdAt'>) => Promise<Result>
  updateProduct: (id: string, data: Partial<Product>) => Promise<Result>
  deleteProduct: (id: string) => Promise<Result>
  createInventoryItem: (data: Omit<InventoryItem, 'id'>) => Promise<Result>
  updateInventoryItem: (id: string, data: Partial<InventoryItem>) => Promise<Result>
  deleteInventoryItem: (id: string) => Promise<Result>
  restock: (ftId: string, itemId: string, qty: number, note: string, expiresAt: string, restockedAt?: string, lotLabel?: string) => Promise<Result>
  registerDisposal: (data: Omit<DisposalRecord, 'id' | 'createdAt'>) => Promise<Result>
  createPromotion: (data: Omit<Promotion, 'id' | 'createdAt'>) => Promise<Result>
  updatePromotion: (id: string, data: Partial<Promotion>) => Promise<Result>
  deletePromotion: (id: string) => Promise<Result>
  incrementPromotionUsage: (promoId: string) => void
  updateFoodTruck: (id: string, data: Partial<FoodTruck>) => Promise<Result>
  configurePaymentGateway: (input: { provider: import('../lib/types').PaymentProvider; environment: 'SANDBOX' | 'PRODUCAO'; accessToken?: string; webhookSecret?: string }) => Promise<Result<{ webhookUrl: string }>>
  removePaymentGateway: () => Promise<Result>
  deleteFoodTruck: (id: string, confirmName?: string) => Promise<Result>
  toggleFoodTruckOpen: (id: string) => void
  addAuditLog: (ftId: string, action: AuditAction, description: string) => void
  submitFeedback: (data: Omit<Feedback, 'id' | 'createdAt'>) => Promise<Result>
  notify: (message: string, type?: Notice['type']) => void
  dismissNotice: () => void
  getMyFoodTruck: () => FoodTruck | null
  getFoodTruckProducts: (ftId: string) => Product[]
  getFoodTruckOrders: (ftId: string) => Order[]
  getFoodTruckReviews: (ftId: string) => Review[]
  getFoodTruckInventory: (ftId: string) => InventoryItem[]
  getFoodTruckPromotions: (ftId: string) => Promotion[]
  getFoodTruckAuditLogs: (ftId: string) => AuditLog[]
  getFoodTruckRestocks: (ftId: string) => Restock[]
  getFoodTruckBatches: (ftId: string) => InventoryBatch[]
  getFoodTruckDisposals: (ftId: string) => DisposalRecord[]
  getClientOrders: (clientId: string) => Order[]
  getOrderById: (id: string) => Order | null
  getActivePromotionsForFoodTruck: (ftId: string) => Promotion[]
}

const AppCtx = createContext<AppContextValue | null>(null)

const POLL_MS = 10_000

export function AppProvider({ children }: { children: React.ReactNode }) {
  const [state, dispatch] = useReducer(reducer, {
    theme: storage.getTheme(),
    ready: false,
    currentUser: null,
    users: [],
    foodTrucks: [],
    products: [],
    inventory: [],
    orders: [],
    favorites: [],
    reviews: [],
    promotions: [],
    restocks: [],
    auditLogs: [],
    feedback: [],
    batches: [],
    disposals: [],
    cart: storage.getCart(),
    authModal: closedModal,
    notice: null,
  })
  const patch = (payload: Partial<AppState>) => dispatch({ type: 'PATCH', payload })
  const userRef = useRef<User | null>(null)
  userRef.current = state.currentUser

  // ---------------------------------------------------------------------------
  // Avisos (toast) — usados para mostrar erros da API sem reescrever as páginas
  // ---------------------------------------------------------------------------
  const notify = useCallback((message: string, type: Notice['type'] = 'error') => {
    patch({ notice: { id: Date.now(), type, message } })
  }, [])
  const dismissNotice = useCallback(() => patch({ notice: null }), [])

  async function run<T = undefined>(fn: () => Promise<T>, opts: { success?: string; silent?: boolean } = {}): Promise<Result<T>> {
    try {
      const data = await fn()
      if (opts.success) notify(opts.success, 'success')
      return { ok: true, data }
    } catch (e) {
      const error = errorMessage(e)
      if (!opts.silent) notify(error, 'error')
      return { ok: false, error }
    }
  }

  // ---------------------------------------------------------------------------
  // Carregamento de dados
  // ---------------------------------------------------------------------------
  const loadManage = useCallback(async (truckId: string, parts: ManagePart[], role: User['role']) => {
    const base = `/manage/food-trucks/${truckId}`
    const managerOnly: ManagePart[] = ['batches', 'restocks', 'disposals', 'promotions', 'audit']
    const allowed = role === 'attendant' ? parts.filter(p => !managerOnly.includes(p)) : parts
    await Promise.all(allowed.map(async part => {
      switch (part) {
        case 'truck': dispatch({ type: 'MERGE_TRUCK', payload: await api.get(base) }); break
        case 'products': dispatch({ type: 'SCOPED', key: 'products', truckId, payload: await api.get(`${base}/products`) }); break
        case 'promotions': dispatch({ type: 'SCOPED', key: 'promotions', truckId, payload: await api.get(`${base}/promotions`) }); break
        case 'inventory': patch({ inventory: await api.get(`${base}/inventory`) }); break
        case 'orders': patch({ orders: await api.get(`${base}/orders`) }); break
        case 'batches': patch({ batches: await api.get(`${base}/batches`) }); break
        case 'restocks': patch({ restocks: await api.get(`${base}/restocks`) }); break
        case 'disposals': patch({ disposals: await api.get(`${base}/disposals`) }); break
        case 'audit': patch({ auditLogs: await api.get(`${base}/audit-logs`) }); break
      }
    }))
  }, [])

  const loadUserData = useCallback(async (user: User) => {
    if (user.type === 'client') {
      const [orders, favorites] = await Promise.all([api.get('/me/orders'), api.get('/me/favorites')])
      patch({ orders, favorites })
    } else if (user.foodTruckId) {
      await loadManage(user.foodTruckId, ['truck', 'products', 'promotions', 'inventory', 'orders', 'batches', 'restocks', 'disposals', 'audit'], user.role)
    }
  }, [loadManage])

  /** Recarrega partes do painel após uma ação do gerente (sempre inclui a auditoria). */
  const reloadManage = useCallback(async (parts: ManagePart[]) => {
    const u = userRef.current
    if (!u?.foodTruckId) return
    try { await loadManage(u.foodTruckId, [...parts, 'audit'], u.role) } catch { /* próximo polling corrige */ }
  }, [loadManage])

  // Boot: catálogo público + restauração da sessão
  useEffect(() => {
    clearLegacyData()
    session.onExpired(() => {
      session.clear()
      dispatch({ type: 'PATCH', payload: userScopedReset })
      notify('Sua sessão expirou. Entre novamente.', 'info')
    })
    ;(async () => {
      try {
        let user: User | null = null
        if (session.refreshToken() && (await api.restoreSession())) {
          user = await api.get('/auth/me')
          userRef.current = user
          patch({ currentUser: user })
        }
        const catalog = await api.get('/catalog')
        patch({ foodTrucks: catalog.foodTrucks, products: catalog.products, promotions: catalog.promotions, reviews: catalog.reviews })
        if (user) await loadUserData(user)
      } catch (e) {
        notify(errorMessage(e))
      } finally {
        patch({ ready: true })
      }
    })()
  }, [])

  // Atualização periódica de pedidos (acompanhamento em tempo quase real)
  useEffect(() => {
    const user = state.currentUser
    if (!user) return
    const tick = async () => {
      if (document.visibilityState === 'hidden') return
      try {
        if (user.type === 'client') patch({ orders: await api.get('/me/orders') })
        else if (user.foodTruckId) patch({ orders: await api.get(`/manage/food-trucks/${user.foodTruckId}/orders`) })
      } catch { /* silencioso */ }
    }
    const id = setInterval(tick, POLL_MS)
    return () => clearInterval(id)
  }, [state.currentUser?.id])

  // Catálogo público é atualizado a cada minuto (trucks abrindo/fechando, promoções)
  useEffect(() => {
    const id = setInterval(async () => {
      if (document.visibilityState === 'hidden') return
      try {
        const catalog = await api.get('/catalog')
        const me = userRef.current
        if (me?.type === 'owner' && me.foodTruckId) {
          const mine = me.foodTruckId
          dispatch({ type: 'PATCH', payload: { reviews: catalog.reviews } })
          catalog.foodTrucks.filter((f: FoodTruck) => f.id !== mine).forEach((f: FoodTruck) => dispatch({ type: 'MERGE_TRUCK', payload: f }))
        } else {
          patch({ foodTrucks: catalog.foodTrucks, products: catalog.products, promotions: catalog.promotions, reviews: catalog.reviews })
        }
      } catch { /* */ }
    }, 60_000)
    return () => clearInterval(id)
  }, [])

  useEffect(() => {
    document.documentElement.classList.toggle('dark', state.theme === 'dark')
  }, [state.theme])

  const toggleTheme = useCallback(() => {
    const next = state.theme === 'light' ? 'dark' : 'light'
    storage.setTheme(next)
    patch({ theme: next })
  }, [state.theme])

  // ---------------------------------------------------------------------------
  // Autenticação
  // ---------------------------------------------------------------------------
  const applyPendingCart = useCallback((user: User, cart: Cart) => {
    const pending = storage.getPendingCartAdd()
    if (!pending) return
    if (user.type === 'client' && (!cart.foodTruckId || cart.foodTruckId === pending.ftId)) {
      const existing = cart.items.find(i => i.cartItemId === pending.item.cartItemId)
      const items = existing
        ? cart.items.map(i => (i.cartItemId === pending.item.cartItemId ? { ...i, quantity: i.quantity + pending.item.quantity } : i))
        : [...cart.items, pending.item]
      const newCart: Cart = { foodTruckId: pending.ftId, foodTruckName: pending.ftName, items, notes: cart.notes }
      storage.saveCart(newCart)
      patch({ cart: newCart })
    }
    storage.clearPendingCartAdd()
  }, [])

  const startSession = useCallback(async (s: any) => {
    session.set(s)
    const user = s.user as User
    userRef.current = user
    patch({ currentUser: user })
    applyPendingCart(user, state.cart)
    try { await loadUserData(user) } catch (e) { notify(errorMessage(e)) }
    return user
  }, [state.cart, loadUserData])

  const login = useCallback(async (email: string, password: string) => {
    try {
      const s = await api.post('/auth/login', { email, password })
      const user = await startSession(s)
      return { ok: true, user }
    } catch (e) {
      return { ok: false, error: errorMessage(e) }
    }
  }, [startSession])

  const logout = useCallback(() => {
    const refreshToken = session.refreshToken()
    if (refreshToken) api.post('/auth/logout', { refreshToken }).catch(() => undefined)
    session.clear()
    userRef.current = null
    patch(userScopedReset)
    // devolve o catálogo público completo
    api.get('/catalog').then(c => patch({ foodTrucks: c.foodTrucks, products: c.products, promotions: c.promotions, reviews: c.reviews })).catch(() => undefined)
  }, [])

  const registerClient = useCallback(async (name: string, email: string, password: string) => {
    try {
      await startSession(await api.post('/auth/register/client', { name, email, password }))
      return { ok: true }
    } catch (e) {
      return { ok: false, error: errorMessage(e) }
    }
  }, [startSession])

  const registerFoodTruck = useCallback(async (ownerName: string, email: string, password: string, ftData: Partial<FoodTruck> & { cnpj: string }) => {
    try {
      const s = await api.post('/auth/register/food-truck', {
        ownerName, email, password,
        foodTruck: {
          name: ftData.name, cnpj: ftData.cnpj, description: ftData.description, category: ftData.category,
          phone: ftData.phone || undefined, location: ftData.location, image: ftData.image || undefined, hours: ftData.hours,
        },
      })
      await startSession(s)
      return { ok: true }
    } catch (e) {
      return { ok: false, error: errorMessage(e) }
    }
  }, [startSession])

  const requestPasswordReset = useCallback((email: string) =>
    run(() => api.post('/auth/forgot-password', { email }), { silent: true }), [])
  const resetPassword = useCallback((token: string, password: string) =>
    run(() => api.post('/auth/reset-password', { token, password }), { silent: true }), [])

  const updateProfile = useCallback((data: { name: string; phone?: string }) => run(async () => {
    const user = await api.patch('/auth/me', data)
    userRef.current = user
    patch({ currentUser: user })
  }, { success: 'Perfil atualizado.' }), [])

  const changePassword = useCallback((currentPassword: string, newPassword: string) =>
    run(() => api.post('/auth/me/password', { currentPassword, newPassword }), { success: 'Senha alterada. Entre novamente nos outros dispositivos.' }), [])

  const openAuthModal = useCallback((mode: AuthModalMode, returnTo?: string) => {
    patch({ authModal: { open: true, mode, returnTo } })
  }, [])
  const closeAuthModal = useCallback(() => patch({ authModal: closedModal }), [])

  // ---------------------------------------------------------------------------
  // Carrinho (local até virar pedido)
  // ---------------------------------------------------------------------------
  const saveCart = (cart: Cart) => { storage.saveCart(cart); patch({ cart }) }

  const addToCart = useCallback((item: CartItem, ftId: string, ftName: string): 'added' | 'conflict' => {
    const cart = state.cart
    if (cart.foodTruckId && cart.foodTruckId !== ftId) return 'conflict'
    const existing = cart.items.find(i => i.cartItemId === item.cartItemId)
    const items = existing
      ? cart.items.map(i => (i.cartItemId === item.cartItemId ? { ...i, quantity: i.quantity + item.quantity } : i))
      : [...cart.items, item]
    saveCart({ foodTruckId: ftId, foodTruckName: ftName, items, notes: cart.notes })
    return 'added'
  }, [state.cart])

  const removeFromCart = useCallback((cartItemId: string) => {
    const items = state.cart.items.filter(i => i.cartItemId !== cartItemId)
    saveCart(items.length === 0 ? emptyCart : { ...state.cart, items })
  }, [state.cart])

  const updateCartQty = useCallback((cartItemId: string, qty: number) => {
    if (qty <= 0) { removeFromCart(cartItemId); return }
    saveCart({ ...state.cart, items: state.cart.items.map(i => (i.cartItemId === cartItemId ? { ...i, quantity: qty } : i)) })
  }, [state.cart, removeFromCart])

  const updateCartNotes = useCallback((notes: string) => saveCart({ ...state.cart, notes }), [state.cart])
  const clearCart = useCallback(() => saveCart(emptyCart), [])

  // ---------------------------------------------------------------------------
  // Pedidos
  // ---------------------------------------------------------------------------
  const placeOrder = useCallback(async (paymentMethod: PaymentMethod, couponCode?: string) => {
    const cart = state.cart
    if (!state.currentUser || !cart.foodTruckId || cart.items.length === 0) return { ok: false as const, error: 'Carrinho vazio.' }
    try {
      const res = await api.post('/orders', {
        foodTruckId: cart.foodTruckId,
        paymentMethod,
        notes: cart.notes || undefined,
        couponCode: couponCode || undefined,
        items: cart.items.map(i => ({
          productId: i.productId,
          quantity: i.quantity,
          addonIds: i.addons.map(a => a.addonId).filter(Boolean),
        })),
      })
      dispatch({ type: 'MERGE_ORDER', payload: res.order })
      saveCart(emptyCart)
      return { ok: true as const, order: res.order as Order, checkoutUrl: res.checkoutUrl as string | null }
    } catch (e) {
      return { ok: false as const, error: errorMessage(e) }
    }
  }, [state.cart, state.currentUser])

  const refreshOrders = useCallback(async () => {
    const u = userRef.current
    if (!u) return
    try {
      if (u.type === 'client') patch({ orders: await api.get('/me/orders') })
      else if (u.foodTruckId) patch({ orders: await api.get(`/manage/food-trucks/${u.foodTruckId}/orders`) })
    } catch { /* */ }
  }, [])

  const updateOrderStatus = useCallback((orderId: string, status: OrderStatus, reason?: string) => run(async () => {
    const u = userRef.current!
    const order = await api.patch(`/manage/food-trucks/${u.foodTruckId}/orders/${orderId}/status`, { status, reason })
    dispatch({ type: 'MERGE_ORDER', payload: order })
    // aceitar consome estoque; recusar/cancelar pode estornar
    if (status === 'Aceito' || status === 'Cancelado') await reloadManage(['inventory', 'batches'])
  }), [reloadManage])

  const refuseOrder = useCallback((orderId: string, reason: string) => run(async () => {
    const u = userRef.current!
    const order = await api.post(`/manage/food-trucks/${u.foodTruckId}/orders/${orderId}/refuse`, { reason })
    dispatch({ type: 'MERGE_ORDER', payload: order })
  }, { success: 'Pedido recusado. O cliente será avisado.' }), [])

  const cancelOrder = useCallback((orderId: string) => run(async () => {
    dispatch({ type: 'MERGE_ORDER', payload: await api.post(`/orders/${orderId}/cancel`) })
  }, { success: 'Pedido cancelado.' }), [])

  const syncOrderPayment = useCallback(async (orderId: string) => {
    try {
      const order = await api.post(`/orders/${orderId}/payment/sync`)
      dispatch({ type: 'MERGE_ORDER', payload: order })
      return order as Order
    } catch {
      return null
    }
  }, [])

  // ---------------------------------------------------------------------------
  // Favoritos e avaliações
  // ---------------------------------------------------------------------------
  const isFavorite = useCallback((foodTruckId: string) =>
    !!state.currentUser && state.favorites.some(f => f.clientId === state.currentUser!.id && f.foodTruckId === foodTruckId),
  [state.currentUser, state.favorites])

  const toggleFavorite = useCallback((foodTruckId: string) => {
    const u = state.currentUser
    if (!u) return
    const was = state.favorites.some(f => f.clientId === u.id && f.foodTruckId === foodTruckId)
    // atualização otimista
    patch({ favorites: was ? state.favorites.filter(f => f.foodTruckId !== foodTruckId) : [...state.favorites, { clientId: u.id, foodTruckId }] })
    const req = was ? api.del(`/me/favorites/${foodTruckId}`) : api.put(`/me/favorites/${foodTruckId}`)
    req.then(favorites => patch({ favorites })).catch(e => { notify(errorMessage(e)); api.get('/me/favorites').then(favorites => patch({ favorites })).catch(() => undefined) })
  }, [state.currentUser, state.favorites])

  const addReview = useCallback((ftId: string, orderId: string, rating: number, comment: string) => run(async () => {
    const review = await api.post(`/orders/${orderId}/review`, { rating, comment })
    patch({ reviews: [review, ...state.reviews] })
    const { foodTruck } = await api.get(`/food-trucks/${ftId}`)
    dispatch({ type: 'MERGE_TRUCK', payload: foodTruck })
  }), [state.reviews])

  // ---------------------------------------------------------------------------
  // Painel do food truck
  // ---------------------------------------------------------------------------
  const base = () => `/manage/food-trucks/${userRef.current?.foodTruckId}`

  const productPayload = (data: Partial<Product>) => ({
    ...(data.name !== undefined && { name: data.name }),
    ...(data.description !== undefined && { description: data.description }),
    ...(data.price !== undefined && { price: data.price }),
    ...(data.image !== undefined && { image: data.image }),
    ...(data.category !== undefined && { category: data.category }),
    ...(data.ingredients !== undefined && { ingredients: data.ingredients }),
    ...(data.averageDailyUsage !== undefined && { averageDailyUsage: data.averageDailyUsage }),
    ...(data.available !== undefined && { available: data.available }),
    ...(data.recipe !== undefined && { recipe: data.recipe.map(r => ({ inventoryItemId: r.inventoryItemId, quantity: r.quantity })) }),
    ...(data.addons !== undefined && {
      addons: data.addons.map(a => ({
        id: a.id, name: a.name, price: a.price, available: a.available,
        inventoryItemId: a.inventoryItemId || null, consumeQty: a.inventoryItemId ? a.consumeQty ?? null : null,
      })),
    }),
  })

  const createProduct = useCallback((data: Omit<Product, 'id' | 'createdAt'>) => run(async () => {
    await api.post(`${base()}/products`, productPayload(data))
    await reloadManage(['products'])
  }, { success: 'Produto criado.' }), [reloadManage])

  const updateProduct = useCallback((id: string, data: Partial<Product>) => run(async () => {
    await api.patch(`${base()}/products/${id}`, productPayload(data))
    await reloadManage(['products'])
  }), [reloadManage])

  const deleteProduct = useCallback((id: string) => run(async () => {
    await api.del(`${base()}/products/${id}`)
    await reloadManage(['products', 'promotions'])
  }, { success: 'Produto excluído.' }), [reloadManage])

  const itemPayload = (d: Partial<InventoryItem>) => ({
    ...(d.name !== undefined && { name: d.name }), ...(d.category !== undefined && { category: d.category }),
    ...(d.quantity !== undefined && { quantity: d.quantity }), ...(d.unit !== undefined && { unit: d.unit }),
    ...(d.minStock !== undefined && { minStock: d.minStock }), ...(d.maxStock !== undefined && { maxStock: d.maxStock }),
  })

  const createInventoryItem = useCallback((data: Omit<InventoryItem, 'id'>) => run(async () => {
    await api.post(`${base()}/inventory`, itemPayload(data))
    await reloadManage(['inventory'])
  }), [reloadManage])

  const updateInventoryItem = useCallback((id: string, data: Partial<InventoryItem>) => run(async () => {
    await api.patch(`${base()}/inventory/${id}`, itemPayload(data))
    await reloadManage(['inventory', 'batches'])
  }), [reloadManage])

  const deleteInventoryItem = useCallback((id: string) => run(async () => {
    await api.del(`${base()}/inventory/${id}`)
    await reloadManage(['inventory', 'batches'])
  }), [reloadManage])

  const restock = useCallback((_ftId: string, itemId: string, qty: number, note: string, expiresAt: string, restockedAt?: string, lotLabel?: string) => run(async () => {
    await api.post(`${base()}/restocks`, {
      inventoryItemId: itemId, quantity: qty, note: note || undefined, expiresAt: expiresAt.slice(0, 10),
      restockedAt: restockedAt || undefined, lotLabel: lotLabel || undefined,
    })
    await reloadManage(['inventory', 'batches', 'restocks'])
  }, { success: 'Reabastecimento registrado.' }), [reloadManage])

  const registerDisposal = useCallback((data: Omit<DisposalRecord, 'id' | 'createdAt'>) => run(async () => {
    await api.post(`${base()}/disposals`, {
      inventoryItemId: data.inventoryItemId, batchId: data.batchId || null, quantity: data.quantity,
      reason: data.reason, estimatedValue: data.estimatedValue,
    })
    await reloadManage(['inventory', 'batches', 'disposals'])
  }, { success: 'Descarte registrado.' }), [reloadManage])

  const promoPayload = (d: Partial<Promotion>) => ({
    ...(d.productId !== undefined && { productId: d.productId }), ...(d.name !== undefined && { name: d.name }),
    ...(d.description !== undefined && { description: d.description }), ...(d.discountType !== undefined && { discountType: d.discountType }),
    ...(d.discountValue !== undefined && { discountValue: d.discountValue }), ...(d.startDate !== undefined && { startDate: d.startDate.slice(0, 10) }),
    ...(d.endDate !== undefined && { endDate: d.endDate.slice(0, 10) }), ...(d.active !== undefined && { active: d.active }),
  })

  const createPromotion = useCallback((data: Omit<Promotion, 'id' | 'createdAt'>) => run(async () => {
    await api.post(`${base()}/promotions`, promoPayload(data))
    await reloadManage(['promotions'])
  }, { success: 'Promoção criada.' }), [reloadManage])

  const updatePromotion = useCallback((id: string, data: Partial<Promotion>) => run(async () => {
    await api.patch(`${base()}/promotions/${id}`, promoPayload(data))
    await reloadManage(['promotions'])
  }), [reloadManage])

  const deletePromotion = useCallback((id: string) => run(async () => {
    await api.del(`${base()}/promotions/${id}`)
    await reloadManage(['promotions'])
  }), [reloadManage])

  // O uso de promoções é contabilizado pelo backend ao registrar o pedido.
  const incrementPromotionUsage = useCallback((_promoId: string) => undefined, [])
  // A auditoria é gravada pelo backend em cada operação.
  const addAuditLog = useCallback((_ftId: string, _action: AuditAction, _description: string) => undefined, [])

  const updateFoodTruck = useCallback((id: string, data: Partial<FoodTruck>) => run(async () => {
    const b = `/manage/food-trucks/${id}`
    const { hours, acceptedPayments, ...rest } = data as Partial<FoodTruck> & { hours?: OperatingHours }
    let ft: FoodTruck | null = null
    if (hours) ft = await api.put(`${b}/hours`, { hours })
    if (acceptedPayments) ft = await api.put(`${b}/payment-methods`, { acceptedPayments })
    const info: Record<string, unknown> = {}
    for (const k of ['name', 'description', 'category', 'phone', 'whatsapp', 'location', 'cep', 'image', 'prepTime'] as const) {
      if ((rest as any)[k] !== undefined) info[k] = (rest as any)[k]
    }
    if (Object.keys(info).length) ft = await api.patch(b, info)
    if (ft) dispatch({ type: 'MERGE_TRUCK', payload: ft })
    await reloadManage([])
  }), [reloadManage])

  const configurePaymentGateway = useCallback((input: { provider: import('../lib/types').PaymentProvider; environment: 'SANDBOX' | 'PRODUCAO'; accessToken?: string; webhookSecret?: string }) => run(async () => {
    const res = await api.put(`${base()}/payment-gateway`, input)
    dispatch({ type: 'MERGE_TRUCK', payload: res.foodTruck })
    return { webhookUrl: res.webhookUrl as string }
  }, { success: 'Gateway de pagamento configurado.' }), [])

  const removePaymentGateway = useCallback(() => run(async () => {
    dispatch({ type: 'MERGE_TRUCK', payload: await api.del(`${base()}/payment-gateway`) })
  }, { success: 'Pagamento online desativado.' }), [])

  const deleteFoodTruck = useCallback((id: string, confirmName?: string) => run(async () => {
    const ft = state.foodTrucks.find(f => f.id === id)
    await api.del(`/manage/food-trucks/${id}`, { confirmName: confirmName ?? ft?.name ?? '' })
    session.clear()
    userRef.current = null
    patch({ ...userScopedReset, foodTrucks: state.foodTrucks.filter(f => f.id !== id) })
  }), [state.foodTrucks])

  const toggleFoodTruckOpen = useCallback((id: string) => {
    const ft = state.foodTrucks.find(f => f.id === id)
    if (!ft) return
    dispatch({ type: 'MERGE_TRUCK', payload: { ...ft, isOpen: !ft.isOpen } })
    api.put(`/manage/food-trucks/${id}/open`, { isOpen: !ft.isOpen })
      .then(updated => { dispatch({ type: 'MERGE_TRUCK', payload: updated }); reloadManage([]) })
      .catch(e => { dispatch({ type: 'MERGE_TRUCK', payload: ft }); notify(errorMessage(e)) })
  }, [state.foodTrucks, reloadManage])

  const upgradePlan = useCallback((ftId: string, plan: SubscriptionPlan) => run(async () => {
    dispatch({ type: 'MERGE_TRUCK', payload: await api.put(`/manage/food-trucks/${ftId}/plan`, { plan }) })
    await reloadManage([])
  }), [reloadManage])

  const submitFeedback = useCallback((data: Omit<Feedback, 'id' | 'createdAt'>) => run(async () => {
    const fb = await api.post('/feedback', { foodTruckId: data.foodTruckId || null, type: data.type, subject: data.subject, message: data.message })
    patch({ feedback: [fb, ...state.feedback] })
  }), [state.feedback])

  // ---------------------------------------------------------------------------
  // Leitura (síncrona, a partir do estado carregado da API)
  // ---------------------------------------------------------------------------
  const getMyFoodTruck = useCallback(() => {
    if (!state.currentUser?.foodTruckId) return null
    return state.foodTrucks.find(ft => ft.id === state.currentUser!.foodTruckId) || null
  }, [state.currentUser, state.foodTrucks])

  const getActivePromotionsForFoodTruck = useCallback((ftId: string): Promotion[] => {
    const today = new Date().toISOString().slice(0, 10)
    return state.promotions.filter(p => p.foodTruckId === ftId && p.active && p.startDate <= today && p.endDate >= today)
  }, [state.promotions])

  const getFoodTruckProducts = useCallback((ftId: string) => state.products.filter(p => p.foodTruckId === ftId), [state.products])
  const getFoodTruckOrders = useCallback((ftId: string) => state.orders.filter(o => o.foodTruckId === ftId && o.status !== 'Aguardando pagamento'), [state.orders])
  const getFoodTruckReviews = useCallback((ftId: string) => state.reviews.filter(r => r.foodTruckId === ftId), [state.reviews])
  const getFoodTruckInventory = useCallback((ftId: string) => state.inventory.filter(i => i.foodTruckId === ftId), [state.inventory])
  const getFoodTruckPromotions = useCallback((ftId: string) => state.promotions.filter(p => p.foodTruckId === ftId), [state.promotions])
  const getFoodTruckAuditLogs = useCallback((ftId: string) => state.auditLogs.filter(l => l.foodTruckId === ftId), [state.auditLogs])
  const getFoodTruckRestocks = useCallback((ftId: string) => state.restocks.filter(r => r.foodTruckId === ftId), [state.restocks])
  const getFoodTruckBatches = useCallback((ftId: string) => state.batches.filter(b => b.foodTruckId === ftId), [state.batches])
  const getFoodTruckDisposals = useCallback((ftId: string) => state.disposals.filter(d => d.foodTruckId === ftId), [state.disposals])
  const getClientOrders = useCallback((clientId: string) => state.orders.filter(o => o.clientId === clientId), [state.orders])
  const getOrderById = useCallback((id: string) => state.orders.find(o => o.id === id) || null, [state.orders])

  const value: AppContextValue = {
    ...state,
    toggleTheme, login, logout, registerClient, registerFoodTruck, requestPasswordReset, resetPassword,
    updateProfile, changePassword, openAuthModal, closeAuthModal,
    addToCart, removeFromCart, updateCartQty, updateCartNotes, clearCart, placeOrder,
    updateOrderStatus, refuseOrder, cancelOrder, syncOrderPayment, refreshOrders, toggleFavorite, isFavorite,
    addReview, createProduct, updateProduct, deleteProduct,
    createInventoryItem, updateInventoryItem, deleteInventoryItem,
    restock, registerDisposal, createPromotion, updatePromotion, deletePromotion, incrementPromotionUsage,
    updateFoodTruck, configurePaymentGateway, removePaymentGateway, deleteFoodTruck, toggleFoodTruckOpen, addAuditLog,
    upgradePlan, submitFeedback, notify, dismissNotice, getMyFoodTruck, getFoodTruckProducts, getFoodTruckOrders,
    getFoodTruckReviews, getFoodTruckInventory, getFoodTruckPromotions,
    getFoodTruckAuditLogs, getFoodTruckRestocks, getFoodTruckBatches, getFoodTruckDisposals,
    getClientOrders, getOrderById, getActivePromotionsForFoodTruck,
  }

  return <AppCtx.Provider value={value}>{children}</AppCtx.Provider>
}

export function useApp() {
  const ctx = useContext(AppCtx)
  if (!ctx) throw new Error('useApp must be inside AppProvider')
  return ctx
}

export { ApiError }
