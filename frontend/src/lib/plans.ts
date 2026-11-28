import type { SubscriptionPlan } from './types'

const monthlyPrices: Record<SubscriptionPlan, number> = { free: 0, essential: 160, professional: 300 }
const currency = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' })

export function monthlyPlanPrice(plan: SubscriptionPlan): string {
  return currency.format(monthlyPrices[plan])
}
