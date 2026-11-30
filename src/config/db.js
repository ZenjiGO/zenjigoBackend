const { Pool, types } = require('pg');
const config = require('./env');
const { translateSql, bind } = require('../db/sql');

types.setTypeParser(20, (value) => (value == null ? null : Number(value)));

const NO_RETURNING = new Set([
  'schema_migrations', 'wallets', 'rider_profiles', 'driver_profiles',
  'driver_financials', 'conversation_members', 'app_settings', 'rider_cancellation_debts'
]);

const pool = new Pool({
  host: config.db.host,
  port: config.db.port,
  user: config.db.user,
  password: config.db.password,
  database: config.db.name,
  max: config.db.connectionLimit || 10
});

function mapError(err) {
  if (!err || !err.code) return err;
  if (err.code === '23505') {
    err.code = 'ER_DUP_ENTRY';
    err.errno = 1062;
  } else if (err.code === '42P01') {
    err.code = 'ER_NO_SUCH_TABLE';
    err.errno = 1146;
    err.message = `Unknown table ${err.message}`;
  } else if (err.code === '42701') {
    err.errno = 1060;
    err.message = `Duplicate column ${err.message}`;
  } else if (err.code === '42P07' || err.code === '42710') {
    err.errno = 1061;
  }
  return err;
}

function shape(res) {
  if (res.command === 'SELECT') return [res.rows, res];
  const id = res.rows && res.rows[0] && res.rows[0].id;
  return [{
    insertId: id == null ? 0 : Number(id),
    affectedRows: res.rowCount || 0,
    changedRows: res.rowCount || 0
  }, res];
}

async function run(client, sql, params, inTx) {
  const statements = translateSql(sql);
  if (!statements.length) return [[], null];
  let last = [[], null];
  for (const statement of statements) {
    const { text, values } = bind(statement, params);
    const table = (text.match(/\bINSERT\s+INTO\s+([A-Za-z0-9_]+)/i) || [])[1];
    const canReturn = table && !NO_RETURNING.has(table) && /^\s*INSERT\s+/i.test(text) && !/\bRETURNING\b/i.test(text);
    try {
      last = shape(await queryOne(client, text, values, canReturn, inTx));
    } catch (err) {
      throw mapError(err);
    }
  }
  return last;
}

async function queryOne(client, text, values, canReturn, inTx) {
  if (!canReturn) return client.query(text, values);
  if (inTx) await client.query('SAVEPOINT zj_ret');
  try {
    const res = await client.query(`${text} RETURNING id`, values);
    if (inTx) await client.query('RELEASE SAVEPOINT zj_ret');
    return res;
  } catch (err) {
    if (inTx) await client.query('ROLLBACK TO SAVEPOINT zj_ret');
    if (err.code !== '42703') throw err;
    return client.query(text, values);
  }
}

async function getConnection() {
  const client = await pool.connect();
  const flag = { current: false };
  return {
    query: (sql, params) => run(client, sql, params, flag.current),
    beginTransaction: async () => {
      await client.query('BEGIN');
      flag.current = true;
    },
    commit: async () => {
      await client.query('COMMIT');
      flag.current = false;
    },
    rollback: async () => {
      await client.query('ROLLBACK');
      flag.current = false;
    },
    release: () => client.release()
  };
}

async function query(sql, params) {
  const [rows] = await run(pool, sql, params, false);
  return rows;
}

async function transaction(callback) {
  const conn = await getConnection();
  try {
    await conn.beginTransaction();
    const result = await callback(conn);
    await conn.commit();
    return result;
  } catch (err) {
    try { await conn.rollback(); } catch (_) { /* already aborted */ }
    throw err;
  } finally {
    conn.release();
  }
}

async function health() {
  await query('SELECT 1');
  return true;
}

module.exports = {
  pool: {
    query: (sql, params) => run(pool, sql, params, false),
    getConnection,
    end: () => pool.end()
  },
  query,
  transaction,
  health
};
