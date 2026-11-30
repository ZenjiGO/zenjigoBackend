require('../config/env');
const fs = require('fs');
const path = require('path');
const db = require('../config/db');

(async () => {
  await db.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
    version VARCHAR(100) PRIMARY KEY,
    applied_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
  )`);

  const dir = path.join(__dirname, '../../database/migrations');
  const files = fs.readdirSync(dir).filter((file) => /^\d+.*\.sql$/.test(file)).sort();

  for (const file of files) {
    const exists = await db.query('SELECT version FROM schema_migrations WHERE version=?', [file]);
    if (exists.length) {
      console.log(`Skipping ${file}`);
      continue;
    }

    const sql = fs.readFileSync(path.join(dir, file), 'utf8');
    const statements = sql
      .split(/;\s*(?:\r?\n|$)/)
      .map((statement) => statement.trim())
      .filter(Boolean);

    const conn = await db.pool.getConnection();
    try {
      await conn.beginTransaction();
      for (const statement of statements) {
        await conn.query('SAVEPOINT zj_mig');
        try {
          await conn.query(statement);
          await conn.query('RELEASE SAVEPOINT zj_mig');
        } catch (error) {
          await conn.query('ROLLBACK TO SAVEPOINT zj_mig');
          if (error && (error.errno === 1061 || error.errno === 1060)) {
            console.log(`  (already present, skipped) ${statement.slice(0, 70)}...`);
            continue;
          }
          throw new Error(`Migration ${file} failed on statement:\n${statement}\n\n${error.message}`);
        }
      }
      await conn.query('INSERT INTO schema_migrations(version) VALUES(?)', [file]);
      await conn.commit();
      console.log(`Applied ${file}`);
    } catch (error) {
      try { await conn.rollback(); } catch (_) { /* already aborted */ }
      throw error;
    } finally {
      conn.release();
    }
  }

  await db.pool.end();
  console.log('Database migration complete.');
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
