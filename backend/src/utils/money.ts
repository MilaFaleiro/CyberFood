/**
 * Aritmética monetária em centavos inteiros (evita erros de ponto flutuante).
 * O banco guarda DECIMAL(10,2); o mysql2 devolve string, convertida aqui.
 */
export const toCents = (v: number | string | null | undefined): number => {
  if (v === null || v === undefined || v === '') return 0
  const n = typeof v === 'string' ? Number(v) : v
  return Math.round(n * 100)
}

export const fromCents = (c: number): number => Math.round(c) / 100
export const centsToDecimal = (c: number): string => (Math.round(c) / 100).toFixed(2)
export const toNumber = (v: number | string | null | undefined): number => (v === null || v === undefined ? 0 : Number(v))

export function applyDiscountCents(priceCents: number, type: 'PERCENTUAL' | 'FIXO', value: number | string): number {
  if (type === 'PERCENTUAL') return Math.max(0, Math.round(priceCents * (1 - Number(value) / 100)))
  return Math.max(0, priceCents - toCents(value))
}
