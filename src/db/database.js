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
      status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','confirmed','rejected','preparing','ready','assigned','in_transit','awaiting_receipt_confirmation','delivered','cancelled')),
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
    CREATE TABLE IF NOT EXISTS order_supplier_fulfillments (
      order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
      supplier_id INTEGER NOT NULL REFERENCES suppliers(id),
      assigned_supplier_id INTEGER NOT NULL REFERENCES suppliers(id),
      status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','confirmed','preparing','ready','rejected','cancelled')),
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY(order_id,supplier_id)
    );
    CREATE TABLE IF NOT EXISTS order_supplier_fulfillment_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      order_id INTEGER NOT NULL,
      supplier_id INTEGER NOT NULL,
      previous_status TEXT,
      new_status TEXT NOT NULL,
      updated_by_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      updated_by_role TEXT NOT NULL,
      remarks TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY(order_id,supplier_id)
        REFERENCES order_supplier_fulfillments(order_id,supplier_id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_order_supplier_fulfillment_history
      ON order_supplier_fulfillment_history(order_id,supplier_id,id);
    CREATE TABLE IF NOT EXISTS deliveries (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      order_id INTEGER NOT NULL UNIQUE REFERENCES orders(id),
      personnel_id INTEGER REFERENCES users(id),
      status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','assigned','picked_up','in_transit','delivered','failed')),
      distance_km REAL,
      estimated_minutes INTEGER,
      assigned_at TEXT,
      delivered_at TEXT
    );
    CREATE TABLE IF NOT EXISTS payments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      order_id INTEGER NOT NULL UNIQUE REFERENCES orders(id),
      provider TEXT NOT NULL DEFAULT 'xendit',
      provider_reference TEXT UNIQUE,
      amount REAL NOT NULL CHECK(amount >= 0),
      currency TEXT NOT NULL DEFAULT 'PHP',
      status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','paid','failed','expired','refunded')),
      checkout_url TEXT,
      payment_channel TEXT,
      verified_by INTEGER REFERENCES users(id),
      verified_at TEXT,
      refund_reference TEXT,
      refunded_at TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS notifications (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id),
      title TEXT NOT NULL,
      message TEXT NOT NULL,
      dedupe_key TEXT,
      entity_type TEXT,
      entity_id INTEGER,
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
  `);
  const fulfillmentColumns = db.prepare("PRAGMA table_info(order_supplier_fulfillments)").all().map((column) => column.name);
  if (!fulfillmentColumns.includes("assigned_supplier_id")) {
    db.exec("ALTER TABLE order_supplier_fulfillments ADD COLUMN assigned_supplier_id INTEGER REFERENCES suppliers(id)");
  }
  db.exec(`
    UPDATE order_supplier_fulfillments
    SET assigned_supplier_id=supplier_id
    WHERE assigned_supplier_id IS NULL;
    CREATE INDEX IF NOT EXISTS idx_order_supplier_fulfillments_assigned_supplier
      ON order_supplier_fulfillments(assigned_supplier_id,status,order_id);
  `);
  const paymentColumns = db.prepare("PRAGMA table_info(payments)").all().map((column) => column.name);
  if (!paymentColumns.includes("payment_channel")) {
    db.exec("ALTER TABLE payments ADD COLUMN payment_channel TEXT");
  }
  migratePaymentStatusConstraint(db);
  const updatedPaymentColumns = db.prepare("PRAGMA table_info(payments)").all().map((column) => column.name);
  if (!updatedPaymentColumns.includes("verified_by")) db.exec("ALTER TABLE payments ADD COLUMN verified_by INTEGER REFERENCES users(id)");
  if (!updatedPaymentColumns.includes("verified_at")) db.exec("ALTER TABLE payments ADD COLUMN verified_at TEXT");
  if (!updatedPaymentColumns.includes("refund_reference")) db.exec("ALTER TABLE payments ADD COLUMN refund_reference TEXT");
  if (!updatedPaymentColumns.includes("refunded_at")) db.exec("ALTER TABLE payments ADD COLUMN refunded_at TEXT");
  const notificationColumns = db.prepare("PRAGMA table_info(notifications)").all().map((column) => column.name);
  if (!notificationColumns.includes("dedupe_key")) db.exec("ALTER TABLE notifications ADD COLUMN dedupe_key TEXT");
  if (!notificationColumns.includes("entity_type")) db.exec("ALTER TABLE notifications ADD COLUMN entity_type TEXT");
  if (!notificationColumns.includes("entity_id")) db.exec("ALTER TABLE notifications ADD COLUMN entity_id INTEGER");
  db.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_notifications_user_dedupe ON notifications(user_id,dedupe_key) WHERE dedupe_key IS NOT NULL");
  const orderColumns = db.prepare("PRAGMA table_info(orders)").all().map((column) => column.name);
  if (!orderColumns.includes("inventory_deducted")) {
    db.exec("ALTER TABLE orders ADD COLUMN inventory_deducted INTEGER NOT NULL DEFAULT 0");
    db.exec("UPDATE orders SET inventory_deducted=1 WHERE status IN ('confirmed','preparing','ready','assigned','in_transit','delivered')");
  }
  migrateOrderStatusConstraint(db);
  db.exec(`
    CREATE TABLE IF NOT EXISTS order_status_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
      previous_status TEXT,
      new_status TEXT NOT NULL,
      updated_by_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      updated_by_role TEXT NOT NULL,
      remarks TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_order_status_history_order ON order_status_history(order_id,id);
    CREATE TABLE IF NOT EXISTS order_delivery_proofs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
      submitted_by INTEGER NOT NULL REFERENCES users(id),
      proof TEXT NOT NULL,
      remarks TEXT,
      verified_by INTEGER REFERENCES users(id),
      verified_at TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_order_delivery_proofs_order ON order_delivery_proofs(order_id,id);
    CREATE TABLE IF NOT EXISTS order_cancellation_requests (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      order_id INTEGER NOT NULL UNIQUE REFERENCES orders(id) ON DELETE CASCADE,
      customer_id INTEGER NOT NULL REFERENCES users(id),
      requested_by_id INTEGER NOT NULL REFERENCES users(id),
      requested_by_role TEXT NOT NULL CHECK(requested_by_role IN ('admin','customer')),
      reason TEXT NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('pending','approved','rejected')),
      requested_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      decided_by INTEGER REFERENCES users(id),
      decided_at TEXT,
      decision_remarks TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_cancellation_requests_status ON order_cancellation_requests(status,requested_at);
    CREATE TABLE IF NOT EXISTS payment_verification_requests (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
      submitted_by INTEGER NOT NULL REFERENCES users(id),
      proof TEXT NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('pending','approved','rejected')),
      submitted_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      decided_by INTEGER REFERENCES users(id),
      decided_at TEXT,
      decision_remarks TEXT
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_payment_verification_pending ON payment_verification_requests(order_id) WHERE status='pending';
    CREATE INDEX IF NOT EXISTS idx_payment_verification_order ON payment_verification_requests(order_id,id);
    CREATE TABLE IF NOT EXISTS payment_status_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      payment_id INTEGER NOT NULL REFERENCES payments(id) ON DELETE CASCADE,
      previous_status TEXT,
      new_status TEXT NOT NULL,
      changed_by_id INTEGER REFERENCES users(id),
      changed_by_role TEXT NOT NULL,
      source TEXT NOT NULL,
      remarks TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_payment_status_history_payment ON payment_status_history(payment_id,id);
  `);
  db.prepare(`
    INSERT INTO order_status_history (order_id,previous_status,new_status,updated_by_role,remarks)
    SELECT o.id,NULL,o.status,'system','Existing order status at workflow migration'
    FROM orders o
    WHERE NOT EXISTS (SELECT 1 FROM order_status_history h WHERE h.order_id=o.id)
  `).run();
  db.prepare(`
    INSERT INTO payment_status_history (payment_id,previous_status,new_status,changed_by_role,source,remarks)
    SELECT p.id,NULL,p.status,'system','migration','Existing payment status at workflow migration'
    FROM payments p
    WHERE NOT EXISTS (SELECT 1 FROM payment_status_history h WHERE h.payment_id=p.id)
  `).run();
  db.prepare(`
    INSERT OR IGNORE INTO order_supplier_fulfillments (order_id,supplier_id,assigned_supplier_id,status)
    SELECT DISTINCT o.id,p.supplier_id,p.supplier_id,
      CASE
        WHEN o.status IN ('assigned','in_transit','awaiting_receipt_confirmation','delivered') THEN 'ready'
        ELSE o.status
      END
    FROM orders o
    JOIN order_items oi ON oi.order_id=o.id
    JOIN products p ON p.id=oi.product_id
  `).run();
  db.prepare(`
    INSERT OR IGNORE INTO order_supplier_fulfillments (order_id,supplier_id,assigned_supplier_id,status)
    SELECT o.id,o.supplier_id,o.supplier_id,
      CASE
        WHEN o.status IN ('assigned','in_transit','awaiting_receipt_confirmation','delivered') THEN 'ready'
        ELSE o.status
      END
    FROM orders o
    WHERE o.supplier_id IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM order_supplier_fulfillments f WHERE f.order_id=o.id)
  `).run();
  db.prepare(`
    INSERT INTO order_supplier_fulfillment_history
      (order_id,supplier_id,previous_status,new_status,updated_by_role,remarks)
    SELECT f.order_id,f.supplier_id,NULL,f.status,'system','Existing supplier fulfillment at workflow migration'
    FROM order_supplier_fulfillments f
    WHERE NOT EXISTS (
      SELECT 1 FROM order_supplier_fulfillment_history h
      WHERE h.order_id=f.order_id AND h.supplier_id=f.supplier_id
    )
  `).run();
  migrateSeedFishCategories(db);
}

function migrateOrderStatusConstraint(db) {
  const definition = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='orders'").get()?.sql || "";
  if (definition.includes("awaiting_receipt_confirmation")) return;
  db.exec("PRAGMA foreign_keys = OFF");
  try {
    db.exec("BEGIN");
    db.exec(`
      CREATE TABLE orders_workflow_migration (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        customer_id INTEGER NOT NULL REFERENCES users(id),
        supplier_id INTEGER REFERENCES suppliers(id),
        status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','confirmed','rejected','preparing','ready','assigned','in_transit','awaiting_receipt_confirmation','delivered','cancelled')),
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
      INSERT INTO orders_workflow_migration
        (id,customer_id,supplier_id,status,delivery_address,latitude,longitude,subtotal,delivery_fee,total,inventory_deducted,rejection_reason,created_at,updated_at)
      SELECT id,customer_id,supplier_id,status,delivery_address,latitude,longitude,subtotal,delivery_fee,total,inventory_deducted,rejection_reason,created_at,updated_at FROM orders;
      DROP TABLE orders;
      ALTER TABLE orders_workflow_migration RENAME TO orders;
      CREATE INDEX IF NOT EXISTS idx_orders_customer ON orders(customer_id);
      CREATE INDEX IF NOT EXISTS idx_orders_status ON orders(status);
    `);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  } finally {
    db.exec("PRAGMA foreign_keys = ON");
  }
}

function migratePaymentStatusConstraint(db) {
  const definition = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='payments'").get()?.sql || "";
  if (definition.includes("'refunded'") && definition.includes("'expired'") && !definition.includes("'cancelled'")) return;
  const columns = new Set(db.prepare("PRAGMA table_info(payments)").all().map((column) => column.name));
  const sourceColumn = (name, fallback = "NULL") => columns.has(name) ? name : fallback;
  db.exec("PRAGMA foreign_keys = OFF");
  try {
    db.exec("BEGIN");
    db.exec(`
      CREATE TABLE payments_workflow_migration (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        order_id INTEGER NOT NULL UNIQUE REFERENCES orders(id),
        provider TEXT NOT NULL DEFAULT 'xendit',
        provider_reference TEXT UNIQUE,
        amount REAL NOT NULL CHECK(amount >= 0),
        currency TEXT NOT NULL DEFAULT 'PHP',
        status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','paid','failed','expired','refunded')),
        checkout_url TEXT,
        payment_channel TEXT,
        verified_by INTEGER REFERENCES users(id),
        verified_at TEXT,
        refund_reference TEXT,
        refunded_at TEXT,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      INSERT INTO payments_workflow_migration
        (id,order_id,provider,provider_reference,amount,currency,status,checkout_url,payment_channel,
          verified_by,verified_at,refund_reference,refunded_at,created_at,updated_at)
      SELECT id,order_id,provider,provider_reference,amount,currency,
        CASE WHEN status='cancelled' THEN 'failed' ELSE status END,
        checkout_url,${sourceColumn("payment_channel")},${sourceColumn("verified_by")},
        ${sourceColumn("verified_at")},${sourceColumn("refund_reference")},${sourceColumn("refunded_at")},
        ${sourceColumn("created_at", "CURRENT_TIMESTAMP")},${sourceColumn("updated_at", "CURRENT_TIMESTAMP")}
      FROM payments;
      DROP TABLE payments;
      ALTER TABLE payments_workflow_migration RENAME TO payments;
    `);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  } finally {
    db.exec("PRAGMA foreign_keys = ON");
  }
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
