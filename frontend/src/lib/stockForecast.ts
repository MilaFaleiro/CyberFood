import type { InventoryItem, Order, Product } from './types'

type ForecastRow = {
  id: string
  name: string
  unit: string
  currentQty: number
  avgDailyConsumption: number
  daysRemaining: number | null
}


export function forecastStock(inventory: InventoryItem[], products: Product[], orders: Order[], now = Date.now()): ForecastRow[] {
  const days = 30
  const dayMs = 86_400_000
  const cutoff = new Date(now - days * dayMs).toISOString()
  const productMap = new Map(products.map(product => [product.id, product]))
  const sales = new Map<string, number>()
  const dailyConsumption = new Map<string, number>()
  const addDailyUsage = (inventoryItemId: string, amount: number) => {
    dailyConsumption.set(inventoryItemId, (dailyConsumption.get(inventoryItemId) ?? 0) + amount)
  }

  for (const order of orders) {
    if (order.status !== 'Retirado' || (order.pickedUpAt ?? order.updatedAt) < cutoff) continue
    for (const item of order.items) {
      sales.set(item.productId, (sales.get(item.productId) ?? 0) + item.quantity)
      const product = productMap.get(item.productId)
      for (const selection of item.addons) {
        const addon = product?.addons.find(option => option.id === selection.addonId)
        if (addon?.inventoryItemId && addon.consumeQty) {
          addDailyUsage(addon.inventoryItemId, addon.consumeQty * item.quantity / days)
        }
      }
    }
  }

  for (const product of products) {
    const unitsSold = sales.get(product.id)
    const ageInDays = Math.ceil((now - Date.parse(product.createdAt)) / dayMs)
    const observedDays = Number.isFinite(ageInDays) ? Math.max(1, Math.min(days, ageInDays)) : days
    const plannedDaily = product.available ? product.averageDailyUsage ?? 0 : 0
    const unitsPerDay = unitsSold ? unitsSold / observedDays : plannedDaily
    for (const ingredient of product.recipe) {
      addDailyUsage(ingredient.inventoryItemId, ingredient.quantity * unitsPerDay)
    }
  }

  const forecastRows: ForecastRow[] = inventory.map(item => {
    const avgDailyConsumption = dailyConsumption.get(item.id) ?? 0
    return {
      id: item.id,
      name: item.name,
      unit: item.unit,
      currentQty: item.quantity,
      avgDailyConsumption,
      daysRemaining: avgDailyConsumption > 0 ? item.quantity / avgDailyConsumption : null,
    }
  })

  forecastRows.sort((a, b) => {
    if (a.avgDailyConsumption === 0 && b.avgDailyConsumption !== 0) return 1
    if (a.avgDailyConsumption !== 0 && b.avgDailyConsumption === 0) return -1
    if (a.daysRemaining === null && b.daysRemaining !== null) return 1
    if (a.daysRemaining !== null && b.daysRemaining === null) return -1
    if (a.daysRemaining === null && b.daysRemaining === null) return 0
    return (a.daysRemaining as number) - (b.daysRemaining as number)
  })

  return forecastRows
}
