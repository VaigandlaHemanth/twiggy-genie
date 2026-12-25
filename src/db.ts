import { PGlite } from '@electric-sql/pglite';
import pg from 'pg';
export interface Db {
  query<T extends Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
  close(): Promise<void>;
}
export async function openDb(connectionString?: string, localPath?:string): Promise<Db> {
  if (connectionString) {
    const pool = new pg.Pool({connectionString});
    return { query: async (sql, p=[]) => (await pool.query(sql,p)).rows, close: () => pool.end()};
  }
  if (process.env.NODE_ENV === 'production') throw new Error('DATABASE_URL required in production');
  const local = new PGlite(localPath);
  await local.waitReady;
  return { query: async <T extends Record<string, unknown>>(sql: string, p: unknown[] = []) => (await local.query<T>(sql,p)).rows, close: () => local.close() };
}
export async function migrate(db: Db) {
  for (const ddl of [
    'CREATE TABLE IF NOT EXISTS restaurants (id text PRIMARY KEY, city text NOT NULL, body jsonb NOT NULL)',
    'CREATE TABLE IF NOT EXISTS dishes (id text PRIMARY KEY, restaurant_id text NOT NULL REFERENCES restaurants(id), body jsonb NOT NULL)',
    'CREATE INDEX IF NOT EXISTS dish_restaurant ON dishes(restaurant_id)',
    'CREATE TABLE IF NOT EXISTS eval_users (id uuid PRIMARY KEY, token_digest text UNIQUE NOT NULL, profile jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), expires_at timestamptz NOT NULL)',
    'ALTER TABLE eval_users ADD COLUMN IF NOT EXISTS approval_digest text',
    "ALTER TABLE eval_users ADD COLUMN IF NOT EXISTS scope text NOT NULL DEFAULT 'interactive' CHECK(scope IN ('interactive','grader'))",
    'CREATE TABLE IF NOT EXISTS eval_token_windows (bucket text NOT NULL,start_s bigint NOT NULL,count integer NOT NULL,PRIMARY KEY(bucket,start_s))',
    'CREATE INDEX IF NOT EXISTS eval_token_window_start ON eval_token_windows(start_s)',
    'CREATE TABLE IF NOT EXISTS carts (user_id uuid PRIMARY KEY REFERENCES eval_users(id), version integer NOT NULL, restaurant_id text, items jsonb NOT NULL)',
    'ALTER TABLE carts ADD COLUMN IF NOT EXISTS restrictions jsonb',
    'CREATE TABLE IF NOT EXISTS previews (id uuid PRIMARY KEY, user_id uuid NOT NULL REFERENCES eval_users(id), cart_version integer NOT NULL, fingerprint text NOT NULL, quote jsonb NOT NULL, expires_at timestamptz NOT NULL, approved_at timestamptz)',
    'ALTER TABLE previews ADD COLUMN IF NOT EXISTS high_value_challenged_at timestamptz',
    'CREATE TABLE IF NOT EXISTS orders (id uuid PRIMARY KEY, user_id uuid NOT NULL REFERENCES eval_users(id), preview_id uuid UNIQUE NOT NULL REFERENCES previews(id), quote jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now())',
    'ALTER TABLE orders ADD COLUMN IF NOT EXISTS cancelled_at timestamptz',
    'CREATE TABLE IF NOT EXISTS accounts (user_id uuid PRIMARY KEY REFERENCES eval_users(id), key_digest text UNIQUE NOT NULL, agent_until timestamptz)',
    // Keep existing key-based accounts usable. New ones have no sign-in key.
    'ALTER TABLE accounts ALTER COLUMN key_digest DROP NOT NULL',
    'ALTER TABLE accounts ADD COLUMN IF NOT EXISTS email_digest text',
    'ALTER TABLE accounts ADD COLUMN IF NOT EXISTS password_hash text',
    'ALTER TABLE accounts ADD COLUMN IF NOT EXISTS delivery_address text',
    'CREATE UNIQUE INDEX IF NOT EXISTS accounts_email ON accounts(email_digest)',
    'CREATE TABLE IF NOT EXISTS browser_sessions (digest text PRIMARY KEY, user_id uuid NOT NULL REFERENCES accounts(user_id), expires_at timestamptz NOT NULL)',
    'CREATE INDEX IF NOT EXISTS session_expiry ON browser_sessions(expires_at)',
  ]) await db.query(ddl);
}

