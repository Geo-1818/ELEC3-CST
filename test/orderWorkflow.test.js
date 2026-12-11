import { test } from "node:test";
import assert from "node:assert/strict";
import { openDatabase, initializeSchema } from "../src/db/database.js";

test("upgrades legacy order status constraints without losing linked rows", (t) => {
  const db = openDatabase(":memory:");
  t.after(() => db.close());
  db.exec(`
    CREATE TABLE users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,name TEXT NOT NULL,email TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,role TEXT NOT NULL,phone TEXT,address TEXT,active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE suppliers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,user_id INTEGER UNIQUE REFERENCES users(id),
      business_name TEXT NOT NULL,address TEXT,phone TEXT,rating REAL DEFAULT 0,active INTEGER NOT NULL DEFAULT 1
    );
    INSERT INTO users (name,email,password_hash,role) VALUES ('Legacy Customer','legacy@test.local','hash','customer');
    INSERT INTO suppliers (business_name) VALUES ('Legacy Supplier');
    CREATE TABLE orders (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      customer_id INTEGER NOT NULL REFERENCES users(id),
      supplier_id INTEGER REFERENCES suppliers(id),
      status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','confirmed','rejected','preparing','ready','assigned','in_transit','delivered','cancelled')),
      delivery_address TEXT NOT NULL,latitude REAL,longitude REAL,subtotal REAL NOT NULL DEFAULT 0,
      delivery_fee REAL NOT NULL DEFAULT 0,total REAL NOT NULL DEFAULT 0,inventory_deducted INTEGER NOT NULL DEFAULT 0,
      rejection_reason TEXT,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    INSERT INTO orders (customer_id,supplier_id,delivery_address) VALUES (1,1,'Legacy address');
    CREATE TABLE payments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,order_id INTEGER NOT NULL UNIQUE REFERENCES orders(id),
      provider TEXT NOT NULL DEFAULT 'xendit',provider_reference TEXT UNIQUE,amount REAL NOT NULL,
      currency TEXT NOT NULL DEFAULT 'PHP',
      status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','paid','failed','cancelled','expired')),
      checkout_url TEXT,payment_channel TEXT,verified_by INTEGER REFERENCES users(id),verified_at TEXT,
      refund_reference TEXT,refunded_at TEXT,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    INSERT INTO payments (order_id,provider_reference,amount,status,payment_channel)
      VALUES (1,'LEGACY-PAYMENT-1',15,'cancelled','GCASH');
    INSERT INTO orders (customer_id,supplier_id,delivery_address) VALUES (1,1,'Expired payment address');
    INSERT INTO payments (order_id,provider_reference,amount,status) VALUES (2,'LEGACY-EXPIRED-1',25,'expired');
    CREATE TABLE order_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
      product_id INTEGER NOT NULL,quantity INTEGER NOT NULL,unit_price REAL NOT NULL,subtotal REAL NOT NULL
    );
    INSERT INTO order_items (order_id,product_id,quantity,unit_price,subtotal) VALUES (1,1,1,10,10);
    CREATE TABLE order_supplier_fulfillments (
      order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
      supplier_id INTEGER NOT NULL REFERENCES suppliers(id),
      status TEXT NOT NULL DEFAULT 'pending',
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY(order_id,supplier_id)
    );
    INSERT INTO order_supplier_fulfillments (order_id,supplier_id,status) VALUES (1,1,'pending');
  `);

  initializeSchema(db);

  assert.equal(db.prepare("SELECT delivery_address FROM orders WHERE id=1").get().delivery_address, "Legacy address");
  assert.equal(db.prepare("SELECT COUNT(*) count FROM order_items WHERE order_id=1").get().count, 1);
  const payment = db.prepare("SELECT status,provider_reference,payment_channel FROM payments WHERE order_id=1").get();
  assert.deepEqual({ ...payment }, {
    status: "failed",
    provider_reference: "LEGACY-PAYMENT-1",
    payment_channel: "GCASH"
  });
  assert.equal(db.prepare("SELECT status FROM payments WHERE order_id=2").get().status, "expired");
  db.prepare("UPDATE orders SET status='awaiting_receipt_confirmation' WHERE id=1").run();
  assert.equal(db.prepare("SELECT status FROM orders WHERE id=1").get().status, "awaiting_receipt_confirmation");
  assert.equal(db.prepare("SELECT COUNT(*) count FROM order_status_history WHERE order_id=1").get().count, 1);
  assert.deepEqual({ ...db.prepare("SELECT supplier_id,status FROM order_supplier_fulfillments WHERE order_id=1").get() }, {
    supplier_id: 1,
    status: "pending"
  });
  assert.equal(db.prepare("SELECT assigned_supplier_id FROM order_supplier_fulfillments WHERE order_id=1").get().assigned_supplier_id, 1);
  assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
});

test("backfills all product-owning suppliers into parent order fulfillments idempotently", (t) => {
  const db = openDatabase(":memory:");
  t.after(() => db.close());
  initializeSchema(db);
  const customerId = Number(db.prepare("INSERT INTO users (name,email,password_hash,role) VALUES (?,?,?,?)")
    .run("Multi Fulfillment Customer", "migration-customer@test.local", "hash", "customer").lastInsertRowid);
  const supplierIds = ["first", "second"].map((name) => {
    const userId = Number(db.prepare("INSERT INTO users (name,email,password_hash,role) VALUES (?,?,?,?)")
      .run(`${name} migration supplier`, `${name}-migration-supplier@test.local`, "hash", "supplier").lastInsertRowid);
    return Number(db.prepare("INSERT INTO suppliers (user_id,business_name) VALUES (?,?)")
      .run(userId, `${name} migration store`).lastInsertRowid);
  });
  const categoryId = Number(db.prepare("INSERT INTO categories (name) VALUES (?)").run("Migration Fish").lastInsertRowid);
  const productIds = supplierIds.map((supplierId, index) => Number(db.prepare(`
    INSERT INTO products (supplier_id,category_id,name,price) VALUES (?,?,?,?)
  `).run(supplierId, categoryId, `Migration Fish ${index}`, 100).lastInsertRowid));
  const orderId = Number(db.prepare(`
    INSERT INTO orders (customer_id,status,delivery_address) VALUES (?,'pending','Migration address')
  `).run(customerId).lastInsertRowid);
  const addItem = db.prepare("INSERT INTO order_items (order_id,product_id,quantity,unit_price,subtotal) VALUES (?,?,1,100,100)");
  productIds.forEach((productId) => addItem.run(orderId, productId));

  initializeSchema(db);
  initializeSchema(db);

  assert.deepEqual(db.prepare(`
    SELECT supplier_id,status FROM order_supplier_fulfillments WHERE order_id=? ORDER BY supplier_id
  `).all(orderId).map((row) => ({ ...row })), [
    { supplier_id: supplierIds[0], status: "pending" },
    { supplier_id: supplierIds[1], status: "pending" }
  ]);
  assert.equal(db.prepare("SELECT COUNT(*) count FROM order_supplier_fulfillment_history WHERE order_id=?").get(orderId).count, 2);
  assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
});
