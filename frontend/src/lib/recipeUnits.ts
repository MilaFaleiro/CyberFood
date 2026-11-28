const mass = { kg: 1000, g: 1 }
const volume = { L: 1000, ml: 1 }

export function recipeUnits(stockUnit: string): string[] {
  if (stockUnit === 'kg' || stockUnit === 'g') return ['kg', 'g']
  if (stockUnit === 'L' || stockUnit === 'ml') return ['L', 'ml']
  return [stockUnit]
}

export function convertRecipeQuantity(quantity: number, from: string, to: string): number {
  if (from === to) return quantity
  if (Object.prototype.hasOwnProperty.call(mass, from) && Object.prototype.hasOwnProperty.call(mass, to)) {
    return quantity * mass[from as keyof typeof mass] / mass[to as keyof typeof mass]
  }
  if (Object.prototype.hasOwnProperty.call(volume, from) && Object.prototype.hasOwnProperty.call(volume, to)) {
    return quantity * volume[from as keyof typeof volume] / volume[to as keyof typeof volume]
  }
  return NaN
}
