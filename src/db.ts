import { PGlite } from '@electric-sql/pglite';
import pg from 'pg';
export interface Db {
  query<T extends Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
  transaction?<T>(work:(tx:Db)=>Promise<T>):Promise<T>;
  close(): Promise<void>;
}
export async function openDb(connectionString?: string, localPath?:string): Promise<Db> {
  if (connectionString) {
    const pool = new pg.Pool({connectionString,connectionTimeoutMillis:10000});
    pool.on('error',()=>console.error('PostgreSQL idle connection lost'));
    return {async transaction(work){
      const client=await pool.connect();
      try{
        await client.query('BEGIN');
        const value=await work({query:async(sql,p=[])=>(await client.query(sql,p)).rows,close:async()=>{}});
        await client.query('COMMIT');
        return value;
      }catch(error){await client.query('ROLLBACK');throw error;}
      finally{client.release();}
    },query: async (sql, p=[]) => (await pool.query(sql,p)).rows, close: () => pool.end()};
  }
  if (process.env.NODE_ENV === 'production') throw new Error('DATABASE_URL required in production');
  const local = new PGlite(localPath);
  await local.waitReady;
  return {transaction:work=>local.transaction(tx=>work({
    query:async <T extends Record<string,unknown>>(sql:string,p:unknown[]=[])=>(await tx.query<T>(sql,p)).rows,
    close:async()=>{}
  })),query: async <T extends Record<string, unknown>>(sql: string, p: unknown[] = []) => (await local.query<T>(sql,p)).rows, close: () => local.close() };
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
    'ALTER TABLE accounts ADD COLUMN IF NOT EXISTS display_name text',
    `CREATE TABLE IF NOT EXISTS saved_places (
       id uuid PRIMARY KEY, user_id uuid REFERENCES accounts(user_id) ON DELETE CASCADE,
       label text NOT NULL, city text NOT NULL, address text NOT NULL,
       UNIQUE(user_id,city,address))`,
    `CREATE TABLE IF NOT EXISTS favourite_restaurants (
       user_id uuid REFERENCES accounts(user_id) ON DELETE CASCADE, restaurant_id text REFERENCES restaurants(id) ON DELETE CASCADE,
       PRIMARY KEY(user_id,restaurant_id))`,
    `CREATE TABLE IF NOT EXISTS last_cart_edit (
       user_id uuid PRIMARY KEY REFERENCES accounts(user_id) ON DELETE CASCADE,
       version integer NOT NULL, previous jsonb NOT NULL, expires_at timestamptz NOT NULL)`,
    'CREATE UNIQUE INDEX IF NOT EXISTS accounts_email ON accounts(email_digest)',
    'CREATE TABLE IF NOT EXISTS browser_sessions (digest text PRIMARY KEY, user_id uuid NOT NULL REFERENCES accounts(user_id), expires_at timestamptz NOT NULL)',
    'CREATE INDEX IF NOT EXISTS session_expiry ON browser_sessions(expires_at)',
    'ALTER TABLE eval_users ADD COLUMN IF NOT EXISTS profile_version integer NOT NULL DEFAULT 0',
    'CREATE INDEX IF NOT EXISTS order_history ON orders(user_id,created_at DESC,id DESC)',
    `CREATE TABLE IF NOT EXISTS chat_memory (
       session_key text PRIMARY KEY, user_id uuid NOT NULL REFERENCES eval_users(id) ON DELETE CASCADE,
       turns jsonb NOT NULL, expires_at timestamptz NOT NULL)`,
    'CREATE INDEX IF NOT EXISTS chat_expiry ON chat_memory(expires_at)',
    `CREATE TABLE IF NOT EXISTS group_drafts (
       id uuid PRIMARY KEY, host uuid NOT NULL REFERENCES accounts(user_id), restaurant_id text NOT NULL REFERENCES restaurants(id), invite_hash text UNIQUE,
       version integer NOT NULL DEFAULT 1, expires_at timestamptz NOT NULL, closed boolean NOT NULL DEFAULT false)`,
    `CREATE TABLE IF NOT EXISTS group_members (
       group_id uuid REFERENCES group_drafts(id) ON DELETE CASCADE, user_id uuid REFERENCES accounts(user_id),
       items jsonb NOT NULL DEFAULT '{}', PRIMARY KEY(group_id,user_id))`,
    'ALTER TABLE group_members ADD COLUMN IF NOT EXISTS joined_at timestamptz NOT NULL DEFAULT now()',
    'CREATE INDEX IF NOT EXISTS groups_by_member ON group_members(user_id)',
    `CREATE TABLE IF NOT EXISTS group_receipts (
       id uuid PRIMARY KEY, group_id uuid NOT NULL REFERENCES group_drafts(id), version integer NOT NULL,
       quote jsonb NOT NULL, participants jsonb NOT NULL, expires_at timestamptz NOT NULL, challenged boolean NOT NULL DEFAULT false)`,
    'ALTER TABLE orders ADD COLUMN IF NOT EXISTS group_id uuid REFERENCES group_drafts(id)',
    'CREATE UNIQUE INDEX IF NOT EXISTS one_group_order ON orders(group_id) WHERE group_id IS NOT NULL',
  ]) await db.query(ddl);
}

