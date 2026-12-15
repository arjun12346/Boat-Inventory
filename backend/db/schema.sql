-- Idempotent migration: safe to run on every boot.
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY, email TEXT UNIQUE NOT NULL, name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin','inventory_manager','analyst','viewer')),
  password_hash TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS agents (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, client_id TEXT UNIQUE NOT NULL,
  secret_hash TEXT NOT NULL, key_hash TEXT UNIQUE NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin','inventory_manager','analyst','viewer')),
  active INTEGER NOT NULL DEFAULT 1, last_used_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS products (
  id INTEGER PRIMARY KEY, sku TEXT UNIQUE NOT NULL COLLATE NOCASE, name TEXT NOT NULL, category TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '', price REAL NOT NULL CHECK (price >= 0), cost REAL NOT NULL DEFAULT 0 CHECK (cost >= 0),
  stock INTEGER NOT NULL DEFAULT 0 CHECK (stock >= 0), reorder_level INTEGER NOT NULL DEFAULT 10 CHECK (reorder_level >= 0),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','draft','archived')),
  image_url TEXT NOT NULL DEFAULT '', source_url TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_products_category ON products(category);
CREATE TABLE IF NOT EXISTS sales (
  id INTEGER PRIMARY KEY, order_id TEXT, sku TEXT NOT NULL COLLATE NOCASE,
  qty INTEGER NOT NULL CHECK (qty > 0), unit_price REAL NOT NULL, revenue REAL NOT NULL,
  channel TEXT NOT NULL DEFAULT 'website', city TEXT NOT NULL DEFAULT '', sold_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sales_sold_at ON sales(sold_at);
CREATE INDEX IF NOT EXISTS idx_sales_sku ON sales(sku);
CREATE TABLE IF NOT EXISTS audit_log (
  id INTEGER PRIMARY KEY, actor_type TEXT NOT NULL, actor TEXT NOT NULL, action TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT '', source TEXT NOT NULL DEFAULT 'api', created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
