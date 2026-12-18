import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";
import { fishCategoryDefinitions, fishCategoryForProduct } from "../utils/fishCategories.js";

export function openDatabase(databasePath = process.env.DATABASE_PATH || "./data/fish-tracker.db") {
  // node:sqlite DatabaseSync is synchronous and appropriate for this small local-file case study.
  fs.mkdirSync(path.dirname(databasePath), { recursive: true });
  const db = new DatabaseSync(databasePath);
  db.exec("PRAGMA foreign_keys = ON");
  db.exec("PRAGMA journal_mode = WAL");
  return db;
}

export function initializeSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL CHECK(role IN ('admin','supplier','customer','delivery')),
      phone TEXT,
      address TEXT,
      active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS suppliers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER UNIQUE REFERENCES users(id),
      business_name TEXT NOT NULL,
      address TEXT,
      phone TEXT,
      rating REAL DEFAULT 0,
      active INTEGER NOT NULL DEFAULT 1
    );
    CREATE TABLE IF NOT EXISTS categories (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      description TEXT
    );
    CREATE TABLE IF NOT EXISTS products (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      supplier_id INTEGER NOT NULL REFERENCES suppliers(id),
      category_id INTEGER NOT NULL REFERENCES categories(id),
      name TEXT NOT NULL,
      description TEXT,
      unit TEXT NOT NULL DEFAULT 'kg',
      price REAL NOT NULL CHECK(price >= 0),
      low_stock_threshold INTEGER NOT NULL DEFAULT 10,
      active INTEGER NOT NULL DEFAULT 1,
      UNIQUE(supplier_id, name)
    );
    CREATE TABLE IF NOT EXISTS inventory (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      product_id INTEGER NOT NULL UNIQUE REFERENCES products(id),
      quantity INTEGER NOT NULL DEFAULT 0 CHECK(quantity >= 0),
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS inventory_transactions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      product_id INTEGER NOT NULL REFERENCES products(id),
      user_id INTEGER NOT NULL REFERENCES users(id),
      type TEXT NOT NULL CHECK(type IN ('IN','OUT','ADJUST','CANCEL_RETURN')),
      quantity INTEGER NOT NULL,
      previous_quantity INTEGER NOT NULL,
      resulting_quantity INTEGER NOT NULL,
      note TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS orders (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      customer_id INTEGER NOT NULL REFERENCES users(id),
      supplier_id INTEGER REFERENCES suppliers(id),
      status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','confirmed','rejected','preparing','ready','assigned','in_transit','delivered','cancelled')),
      delivery_address TEXT NOT NULL,
      latitude REAL,
      longitude REAL,
      subtotal REAL NOT NULL DEFAULT 0,
      delivery_fee REAL NOT NULL DEFAULT 0,
      total REAL NOT NULL DEFAULT 0,
      inventory_deducted INTEGER NOT NULL DEFAULT 0,
      rejection_reason TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS order_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
      product_id INTEGER NOT NULL REFERENCES products(id),
      quantity INTEGER NOT NULL CHECK(quantity > 0),
      unit_price REAL NOT NULL CHECK(unit_price >= 0),
      subtotal REAL NOT NULL CHECK(subtotal >= 0)
    );
    CREATE TABLE IF NOT EXISTS deliveries (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      order_id INTEGER NOT NULL UNIQUE REFERENCES orders(id),
      personnel_id INTEGER REFERENCES users(id),
      status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','assigned','picked_up','in_transit','delivered','failed')),
      distance_km REAL,
      estimated_minutes INTEGER,
      assigned_at TEXT,
      delivered_at TEXT,
      current_latitude REAL,
      current_longitude REAL,
      location_updated_at TEXT
    );
    CREATE TABLE IF NOT EXISTS harvest_records (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      product_id INTEGER NOT NULL REFERENCES products(id),
      harvest_date TEXT NOT NULL,
      quantity INTEGER NOT NULL CHECK(quantity > 0),
      catch_difficulty INTEGER NOT NULL CHECK(catch_difficulty BETWEEN 1 AND 5),
      market_price REAL NOT NULL CHECK(market_price >= 0)
    );
    CREATE TABLE IF NOT EXISTS payments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      order_id INTEGER NOT NULL UNIQUE REFERENCES orders(id),
      provider TEXT NOT NULL DEFAULT 'xendit',
      provider_reference TEXT UNIQUE,
      amount REAL NOT NULL CHECK(amount >= 0),
      currency TEXT NOT NULL DEFAULT 'PHP',
      status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','paid','failed','cancelled','expired')),
      checkout_url TEXT,
      payment_channel TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS notifications (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id),
      title TEXT NOT NULL,
      message TEXT NOT NULL,
      read INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS audit_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER REFERENCES users(id),
      action TEXT NOT NULL,
      entity_type TEXT NOT NULL,
      entity_id INTEGER,
      details TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS idempotency_requests (
      scope_key TEXT PRIMARY KEY,
      order_id INTEGER NOT NULL UNIQUE REFERENCES orders(id) ON DELETE CASCADE,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_products_supplier ON products(supplier_id);
    CREATE INDEX IF NOT EXISTS idx_orders_customer ON orders(customer_id);
    CREATE INDEX IF NOT EXISTS idx_orders_status ON orders(status);
    CREATE INDEX IF NOT EXISTS idx_inventory_quantity ON inventory(quantity);
    CREATE INDEX IF NOT EXISTS idx_notifications_user_created ON notifications(user_id,created_at DESC,id DESC);
  `);
  const paymentColumns = db.prepare("PRAGMA table_info(payments)").all().map((column) => column.name);
  if (!paymentColumns.includes("payment_channel")) {
    db.exec("ALTER TABLE payments ADD COLUMN payment_channel TEXT");
  }
  const orderColumns = db.prepare("PRAGMA table_info(orders)").all().map((column) => column.name);
  if (!orderColumns.includes("inventory_deducted")) {
    db.exec("ALTER TABLE orders ADD COLUMN inventory_deducted INTEGER NOT NULL DEFAULT 0");
    db.exec("UPDATE orders SET inventory_deducted=1 WHERE status IN ('confirmed','preparing','ready','assigned','in_transit','delivered')");
  }
  const deliveryColumns = db.prepare("PRAGMA table_info(deliveries)").all().map((column) => column.name);
  for (const column of ["current_latitude", "current_longitude", "location_updated_at"]) {
    if (!deliveryColumns.includes(column)) {
      const type = column === "location_updated_at" ? "TEXT" : "REAL";
      db.exec(`ALTER TABLE deliveries ADD COLUMN ${column} ${type}`);
    }
  }
  migrateSeedFishCategories(db);
}

function migrateSeedFishCategories(db) {
  const placeholders = db.prepare("SELECT id,name FROM categories WHERE name LIKE 'Fish Category %'").all();
  const seededProducts = db.prepare("SELECT id,name FROM products WHERE description LIKE 'Fictional sample seafood product %'").all();
  if (!placeholders.length && !seededProducts.length) return;
  runTransaction(db, () => {
    const insertCategory = db.prepare("INSERT INTO categories (name,description) VALUES (?,?) ON CONFLICT(name) DO NOTHING");
    for (const [name, description] of fishCategoryDefinitions) insertCategory.run(name, description);
    const categoryIds = new Map(db.prepare("SELECT id,name FROM categories").all().map((category) => [category.name, category.id]));
    const updateProduct = db.prepare("UPDATE products SET category_id=? WHERE id=?");
    for (const product of seededProducts) {
      const categoryName = fishCategoryForProduct(product.name);
      if (categoryName) updateProduct.run(categoryIds.get(categoryName), product.id);
    }
    const removeEmptyPlaceholder = db.prepare(`
      DELETE FROM categories
      WHERE id=? AND NOT EXISTS (SELECT 1 FROM products WHERE category_id=?)
    `);
    for (const category of placeholders) {
      if (/^Fish Category \d+$/.test(category.name)) removeEmptyPlaceholder.run(category.id, category.id);
    }
  });
}

export function runTransaction(db, work) {
  db.exec("BEGIN");
  try {
    const result = work();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}
