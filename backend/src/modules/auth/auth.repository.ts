import type { Db } from '../../db/pool.js'
import { execute, query, queryOne } from '../../db/pool.js'

export const authRepository = {
  findByEmail: (db: Db, email: string) =>
    queryOne(db, 'SELECT * FROM usuario WHERE email = :email AND anonimizado_em IS NULL', { email }),

  findById: (db: Db, id: number) =>
    queryOne(db, 'SELECT * FROM usuario WHERE id = :id AND anonimizado_em IS NULL', { id }),

  membership: (db: Db, userId: number) =>
    queryOne<{ truck_id: number; papel: string }>(db, `
      SELECT m.truck_id, m.papel FROM truck_membro m
        JOIN food_truck ft ON ft.id = m.truck_id AND ft.excluido_em IS NULL
       WHERE m.usuario_id = :userId ORDER BY m.criado_em LIMIT 1`, { userId }),

  async insertUser(db: Db, u: { nome: string; email: string; telefone?: string | null; senhaHash: string; papel: string }) {
    const r = await execute(db, `
      INSERT INTO usuario (nome, email, telefone, senha_hash, papel, aceite_termos_em)
      VALUES (:nome, :email, :telefone, :senhaHash, :papel, UTC_TIMESTAMP())`, { ...u, telefone: u.telefone ?? null })
    return r.insertId
  },

  updateProfile: (db: Db, id: number, data: { nome: string; telefone: string | null }) =>
    execute(db, 'UPDATE usuario SET nome = :nome, telefone = :telefone WHERE id = :id', { id, ...data }),

  updatePassword: (db: Db, id: number, senhaHash: string) =>
    execute(db, 'UPDATE usuario SET senha_hash = :senhaHash WHERE id = :id', { id, senhaHash }),

  insertRefresh: (db: Db, userId: number, tokenHash: string, days: number) =>
    execute(db, `INSERT INTO refresh_token (usuario_id, token_hash, expira_em)
                 VALUES (:userId, :tokenHash, DATE_ADD(UTC_TIMESTAMP(), INTERVAL :days DAY))`, { userId, tokenHash, days }),

  findRefresh: (db: Db, tokenHash: string) =>
    queryOne(db, `SELECT * FROM refresh_token WHERE token_hash = :tokenHash FOR UPDATE`, { tokenHash }),

  revokeRefresh: (db: Db, id: number) =>
    execute(db, 'UPDATE refresh_token SET revogado_em = UTC_TIMESTAMP() WHERE id = :id AND revogado_em IS NULL', { id }),

  revokeAllRefresh: (db: Db, userId: number) =>
    execute(db, 'UPDATE refresh_token SET revogado_em = UTC_TIMESTAMP() WHERE usuario_id = :userId AND revogado_em IS NULL', { userId }),

  insertReset: (db: Db, userId: number, tokenHash: string, minutes: number) =>
    execute(db, `INSERT INTO recuperacao_senha (usuario_id, token_hash, expira_em)
                 VALUES (:userId, :tokenHash, DATE_ADD(UTC_TIMESTAMP(), INTERVAL :minutes MINUTE))`, { userId, tokenHash, minutes }),

  findValidReset: (db: Db, tokenHash: string) =>
    queryOne(db, `SELECT * FROM recuperacao_senha
                   WHERE token_hash = :tokenHash AND usado_em IS NULL AND expira_em > UTC_TIMESTAMP() FOR UPDATE`, { tokenHash }),

  markResetUsed: (db: Db, id: number) =>
    execute(db, 'UPDATE recuperacao_senha SET usado_em = UTC_TIMESTAMP() WHERE id = :id', { id }),

  /** LGPD: exclusão de conta do cliente = anonimização (pedidos continuam para fins fiscais). */
  anonymize: async (db: Db, id: number) => {
    await execute(db, `
      UPDATE usuario SET nome = 'Cliente removido', email = CONCAT('removido+', id, '@anonimo.cyberfood'),
             telefone = NULL, senha_hash = '!', ativo = FALSE, anonimizado_em = UTC_TIMESTAMP()
       WHERE id = :id`, { id })
    await execute(db, `UPDATE pedido SET cliente_nome = 'Cliente removido' WHERE cliente_id = :id`, { id })
    await execute(db, `UPDATE avaliacao SET cliente_nome = 'Cliente removido' WHERE cliente_id = :id`, { id })
    await execute(db, 'DELETE FROM favorito WHERE cliente_id = :id', { id })
    await execute(db, 'DELETE FROM refresh_token WHERE usuario_id = :id', { id })
  },

  listSessions: (db: Db, userId: number) =>
    query(db, 'SELECT id, criado_em, expira_em FROM refresh_token WHERE usuario_id = :userId AND revogado_em IS NULL', { userId }),
}
