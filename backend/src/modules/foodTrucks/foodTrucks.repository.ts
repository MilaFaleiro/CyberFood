import type { Db } from '../../db/pool.js'
import { execute, query, queryOne } from '../../db/pool.js'
import { DAY_KEYS, PAYMENT_CODE, type PaymentCode, type PaymentLabel } from '../../utils/domain.js'

export type HoursInput = Record<string, { open: boolean; start: string; end: string }>

export const DEFAULT_HOURS: HoursInput = {
  seg: { open: true, start: '10:00', end: '20:00' },
  ter: { open: true, start: '10:00', end: '20:00' },
  qua: { open: true, start: '10:00', end: '20:00' },
  qui: { open: true, start: '10:00', end: '20:00' },
  sex: { open: true, start: '10:00', end: '22:00' },
  sab: { open: true, start: '11:00', end: '22:00' },
  dom: { open: false, start: '11:00', end: '18:00' },
}

export const foodTrucksRepository = {
  async insert(db: Db, t: {
    donoId: number; nome: string; cnpj: string; descricao?: string; categoria?: string; telefone?: string;
    localizacao?: string; imagemUrl?: string | null
  }) {
    const r = await execute(db, `
      INSERT INTO food_truck (dono_id, nome, cnpj, descricao, categoria, telefone, whatsapp, localizacao, imagem_url)
      VALUES (:donoId, :nome, :cnpj, :descricao, :categoria, :telefone, :telefone, :localizacao, :imagemUrl)`, {
      donoId: t.donoId, nome: t.nome, cnpj: t.cnpj, descricao: t.descricao ?? '', categoria: t.categoria || 'Outros',
      telefone: t.telefone || null, localizacao: t.localizacao ?? '', imagemUrl: t.imagemUrl || null,
    })
    return r.insertId
  },

  addMember: (db: Db, truckId: number, userId: number, papel: 'GERENTE' | 'ATENDENTE') =>
    execute(db, 'INSERT INTO truck_membro (truck_id, usuario_id, papel) VALUES (:truckId, :userId, :papel)', { truckId, userId, papel }),

  async replaceHours(db: Db, truckId: number, hours: HoursInput) {
    await execute(db, 'DELETE FROM horario_funcionamento WHERE truck_id = :truckId', { truckId })
    for (const dia of DAY_KEYS) {
      const h = hours[dia] ?? DEFAULT_HOURS[dia]
      await execute(db, `INSERT INTO horario_funcionamento (truck_id, dia, aberto, inicio, fim)
                         VALUES (:truckId, :dia, :aberto, :inicio, :fim)`, { truckId, dia, aberto: h.open, inicio: h.start, fim: h.end })
    }
  },

  async replacePayments(db: Db, truckId: number, labels: PaymentLabel[]) {
    await execute(db, 'DELETE FROM truck_forma_pagamento WHERE truck_id = :truckId', { truckId })
    for (const label of new Set(labels)) {
      await execute(db, 'INSERT INTO truck_forma_pagamento (truck_id, forma) VALUES (:truckId, :forma)', { truckId, forma: PAYMENT_CODE[label] })
    }
  },

  findById: (db: Db, id: number) =>
    queryOne(db, 'SELECT * FROM food_truck WHERE id = :id AND excluido_em IS NULL', { id }),

  findByIdForUpdate: (db: Db, id: number) =>
    queryOne(db, 'SELECT * FROM food_truck WHERE id = :id AND excluido_em IS NULL FOR UPDATE', { id }),

  cnpjExists: async (db: Db, cnpj: string) =>
    !!(await queryOne(db, 'SELECT id FROM food_truck WHERE cnpj = :cnpj', { cnpj })),

  listActive: (db: Db) =>
    query(db, 'SELECT * FROM food_truck WHERE excluido_em IS NULL ORDER BY demo DESC, nota_media DESC, id'),

  hoursFor: (db: Db, truckIds: number[]) =>
    truckIds.length
      ? query(db, `SELECT * FROM horario_funcionamento WHERE truck_id IN (${truckIds.map(Number).join(',')})`)
      : Promise.resolve([]),

  paymentsFor: (db: Db, truckIds: number[]) =>
    truckIds.length
      ? query<{ truck_id: number; forma: PaymentCode }>(db, `SELECT * FROM truck_forma_pagamento WHERE truck_id IN (${truckIds.map(Number).join(',')}) ORDER BY FIELD(forma,'PIX','CARTAO_CREDITO','CARTAO_DEBITO','DINHEIRO','PIX_RETIRADA','CARTAO_RETIRADA')`)
      : Promise.resolve([] as { truck_id: number; forma: PaymentCode }[]),

  update: (db: Db, id: number, fields: Record<string, unknown>) => {
    const keys = Object.keys(fields)
    if (!keys.length) return Promise.resolve(null)
    const set = keys.map(k => `\`${k}\` = :${k}`).join(', ')
    return execute(db, `UPDATE food_truck SET ${set} WHERE id = :id`, { ...fields, id })
  },
}
