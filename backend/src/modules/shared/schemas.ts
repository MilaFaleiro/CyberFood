import { z } from 'zod'
import { DAY_KEYS, PAYMENT_LABELS } from '../../utils/domain.js'

export const idParam = z.coerce.number().int().positive()
export const truckParams = z.object({ truckId: idParam })
export const truckItemParams = z.object({ truckId: idParam, id: idParam })
export const idParams = z.object({ id: idParam })

export const email = z.string().trim().toLowerCase().max(254).email('Informe um e-mail válido.')
export const password = z
  .string()
  .min(8, 'A senha deve ter pelo menos 8 caracteres.')
  .max(72, 'A senha deve ter no máximo 72 caracteres.')
  .refine(v => v === v.trim(), 'A senha não pode ter espaços no início ou no fim.')
export const phone = z.string().trim().max(20).regex(/^[\d\s()+-]*$/, 'Telefone inválido.')
export const money = z.coerce.number().min(0).max(99_999_999.99).transform(v => Math.round(v * 100) / 100)
export const quantity = z.coerce.number().min(0).max(999_999_999).transform(v => Math.round(v * 1000) / 1000)
export const dateOnly = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Data inválida (AAAA-MM-DD).')
export const url = z.string().trim().max(500).url('URL inválida.').or(z.literal(''))

export const daySchedule = z.object({
  open: z.boolean(),
  start: z.string().regex(/^\d{2}:\d{2}$/),
  end: z.string().regex(/^\d{2}:\d{2}$/),
})
export const operatingHours = z.object(Object.fromEntries(DAY_KEYS.map(d => [d, daySchedule])) as Record<(typeof DAY_KEYS)[number], typeof daySchedule>)
export const paymentLabel = z.enum(PAYMENT_LABELS)

export function validateCnpj(value: string): boolean {
  const d = value.replace(/\D/g, '')
  if (d.length !== 14 || /^(\d)\1{13}$/.test(d)) return false
  const calc = (digits: string, weights: number[]) => {
    const sum = weights.reduce((acc, w, i) => acc + w * Number(digits[i]), 0)
    const rem = sum % 11
    return rem < 2 ? 0 : 11 - rem
  }
  return calc(d, [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]) === Number(d[12]) &&
    calc(d, [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]) === Number(d[13])
}
export const cnpj = z.string().refine(validateCnpj, 'CNPJ inválido.').transform(v => v.replace(/\D/g, ''))
