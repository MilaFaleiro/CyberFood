import request from 'supertest'
import { createApp } from '../src/app.js'
import { pool, query, queryOne } from '../src/db/pool.js'

export const app = createApp()
export const api = () => request(app)
export { pool, query, queryOne }

let seq = 0
export const uniqueEmail = (p = 'user') => `${p}.${Date.now()}.${++seq}@teste.com`

/** Gera um CNPJ válido aleatório. */
export function makeCnpj(): string {
  const base = Array.from({ length: 12 }, (_, i) => (i < 8 ? Math.floor(Math.random() * 10) : [0, 0, 0, 1][i - 8]))
  const calc = (d: number[], w: number[]) => { const r = d.reduce((a, v, i) => a + v * w[i], 0) % 11; return r < 2 ? 0 : 11 - r }
  const d1 = calc(base, [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2])
  const d2 = calc([...base, d1], [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2])
  return [...base, d1, d2].join('')
}

export async function registerClient(name = 'Cliente Teste') {
  const email = uniqueEmail('cliente')
  const res = await api().post('/api/v1/auth/register/client').send({ name, email, password: 'senhaSegura123' })
  if (res.status !== 201) throw new Error(JSON.stringify(res.body))
  return { ...res.body.data, email, auth: `Bearer ${res.body.data.accessToken}` }
}

export async function registerTruck(name = 'Truck Teste') {
  const email = uniqueEmail('dono')
  const res = await api().post('/api/v1/auth/register/food-truck').send({
    ownerName: 'Dono Teste', email, password: 'senhaSegura123',
    foodTruck: { name, cnpj: makeCnpj(), category: 'Outros', phone: '(71) 99999-0000', location: 'Salvador, BA' },
  })
  if (res.status !== 201) throw new Error(JSON.stringify(res.body))
  const truckId = res.body.data.user.foodTruckId as string
  return { ...res.body.data, email, truckId, auth: `Bearer ${res.body.data.accessToken}` }
}

export async function login(email: string, password = 'senha123') {
  const res = await api().post('/api/v1/auth/login').send({ email, password })
  if (res.status !== 200) throw new Error(JSON.stringify(res.body))
  return { ...res.body.data, auth: `Bearer ${res.body.data.accessToken}` }
}

export async function eventsFor(aggregateId: string | number, tipo?: string) {
  return query(pool, `SELECT * FROM outbox_evento WHERE agregado_id = :id ${tipo ? 'AND tipo = :tipo' : ''} ORDER BY id`, { id: String(aggregateId), tipo })
}
