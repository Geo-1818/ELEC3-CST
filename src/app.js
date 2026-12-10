import express from "express";
import cors from "cors";
import helmet from "helmet";
import jwt from "jsonwebtoken";
import bcrypt from "bcryptjs";
import crypto from "node:crypto";
import { authenticate, authorize, getJwtSecret } from "./middleware/auth.js";
import { errorHandler } from "./middleware/error.js";
import { requestLogger } from "./middleware/logger.js";
import { HttpError, badRequest, notFound, forbidden } from "./utils/errors.js";
import { validateOrderItems, calculateOrderTotals, transitionOrder } from "./services/orderService.js";
import { geocodeAddress, calculateRoute } from "./services/externalService.js";
import { runTransaction } from "./db/database.js";

export function createApp(db) {
  const app = express();
  app.disable("x-powered-by");
  app.use(helmet({ contentSecurityPolicy: false }));
  app.use(cors());
  app.use(requestLogger);
  app.use(express.json({ limit: "1mb" }));
  app.use(express.urlencoded({ extended: true }));

  const xenditMode = () => (process.env.XENDIT_MODE || "sandbox").toLowerCase();
  const xenditConfigured = () => Boolean(process.env.XENDIT_SECRET_KEY);
  const xenditWebhookConfigured = () => Boolean(process.env.XENDIT_WEBHOOK_TOKEN);

  async function createXenditInvoice(order, payment) {
    if (!xenditConfigured()) {
      const error = new Error("Xendit integration is not configured");
      error.status = 503;
      error.code = "PAYMENT_NOT_CONFIGURED";
      throw error;
    }
    const baseUrl = process.env.APP_BASE_URL || "";
    const externalId = payment.provider_reference || `FISH-${order.id}-${crypto.randomBytes(6).toString("hex")}`;
    const response = await fetch("https://api.xendit.co/v2/invoices", {
      method: "POST",
      headers: {
        Authorization: `Basic ${Buffer.from(`${process.env.XENDIT_SECRET_KEY}:`).toString("base64")}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        external_id: externalId,
        amount: Number(order.total),
        currency: "PHP",
        success_redirect_url: baseUrl ? `${baseUrl}/?payment=success&reference=${encodeURIComponent(externalId)}` : undefined,
        failure_redirect_url: baseUrl ? `${baseUrl}/?payment=failed&reference=${encodeURIComponent(externalId)}` : undefined,
        description: `FishTrack order #${order.id}`
      })
    });
    const data = await response.json().catch(() => null);
    if (!response.ok) {
      const error = new Error(data?.message || "Xendit invoice creation failed");
      error.status = response.status === 401 ? 502 : 502;
      error.code = "PROVIDER_ERROR";
      throw error;
    }
    if (!data?.id || !data?.invoice_url) {
      const error = new Error("Xendit returned an incomplete invoice response");
      error.status = 502;
      error.code = "PROVIDER_ERROR";
      throw error;
    }
    return { externalId, providerReference: externalId, checkoutUrl: data.invoice_url };
  }

  app.get("/api/health", (_req, res) => res.json({ status: "ok", service: "fish-supplier-tracker" }));

  app.post("/api/auth/register", (req, res, next) => {
    try {
      const { name, email, password, phone, address } = req.body;
      if (!name || !email || typeof password !== "string" || password.length < 8) throw badRequest("Name, email and an 8-character password are required");
      const role = "customer";
      if (db.prepare("SELECT id FROM users WHERE email=?").get(email.toLowerCase().trim())) throw badRequest("Email is already registered");
      const result = db.prepare("INSERT INTO users (name,email,password_hash,role,phone,address) VALUES (?,?,?,?,?,?)")
        .run(name.trim(), email.toLowerCase().trim(), bcrypt.hashSync(password, 10), role, phone || null, address || null);
      const user = db.prepare("SELECT id,name,email,role FROM users WHERE id=?").get(Number(result.lastInsertRowid));
      if (role === "supplier") db.prepare("INSERT INTO suppliers (user_id,business_name,address,phone) VALUES (?,?,?,?)")
        .run(user.id, `${name}'s Fish Supply`, address || null, phone || null);
      const token = jwt.sign({ id: user.id, role: user.role }, getJwtSecret(), { expiresIn: process.env.JWT_EXPIRES_IN || "8h" });
      res.status(201).json({ token, user });
    } catch (error) { next(error); }
  });

  app.post("/api/auth/login", (req, res, next) => {
    try {
      const { email, password } = req.body;
      if (!email || !password) throw badRequest("Email and password are required");
      const user = db.prepare("SELECT * FROM users WHERE email=? AND active=1").get(email.toLowerCase().trim());
      if (!user || !bcrypt.compareSync(password, user.password_hash)) throw badRequest("Invalid email or password");
      const token = jwt.sign({ id: user.id, role: user.role }, getJwtSecret(), { expiresIn: process.env.JWT_EXPIRES_IN || "8h" });
      res.json({ token, user: { id: user.id, name: user.name, email: user.email, role: user.role } });
    } catch (error) { next(error); }
  });

  app.post("/api/auth/logout", authenticate, (_req, res) => res.json({ message: "Logged out successfully" }));
  app.get("/api/auth/me", authenticate, (req, res, next) => {
    const user = db.prepare("SELECT id,name,email,role,phone,address FROM users WHERE id=?").get(req.user.id);
    if (!user) return next(notFound("User"));
    res.json({ user });
  });

  app.get("/api/users", authenticate, authorize("admin"), (_req, res) => {
    res.json(db.prepare("SELECT id,name,email,role,phone,address,active,created_at FROM users ORDER BY id").all());
  });
  app.post("/api/users", authenticate, authorize("admin"), (req, res, next) => {
    try {
      const { name, email, password, role, phone, address } = req.body;
      if (!name?.trim() || !email?.trim() || typeof password !== "string" || password.length < 8) {
        throw badRequest("Name, email and an 8-character password are required");
      }
      if (!["admin", "supplier", "customer", "delivery"].includes(role)) throw badRequest("Valid role is required");
      if (db.prepare("SELECT id FROM users WHERE email=?").get(email.toLowerCase().trim())) throw badRequest("Email is already registered");
      const result = db.prepare("INSERT INTO users (name,email,password_hash,role,phone,address) VALUES (?,?,?,?,?,?)")
        .run(name.trim(), email.toLowerCase().trim(), bcrypt.hashSync(password, 10), role, phone || null, address || null);
      const userId = Number(result.lastInsertRowid);
      if (role === "supplier") {
        db.prepare("INSERT INTO suppliers (user_id,business_name,address,phone) VALUES (?,?,?,?)")
          .run(userId, `${name.trim()}'s Fish Supply`, address || null, phone || null);
      }
      res.status(201).json(db.prepare("SELECT id,name,email,role,phone,address,active FROM users WHERE id=?").get(userId));
    } catch (error) { next(error); }
  });
  app.put("/api/users/:id", authenticate, authorize("admin"), (req, res, next) => {
    const id = Number(req.params.id);
    const existing = db.prepare("SELECT * FROM users WHERE id=?").get(id);
    if (!existing) return next(notFound("User"));
    const { name, phone, address, role, active } = req.body;
    if (role && !["admin", "supplier", "customer", "delivery"].includes(role)) throw badRequest("Invalid role");
    db.prepare("UPDATE users SET name=COALESCE(?,name), phone=COALESCE(?,phone), address=COALESCE(?,address), role=COALESCE(?,role), active=COALESCE(?,active) WHERE id=?")
      .run(name ?? null, phone ?? null, address ?? null, role ?? null, active === undefined ? null : Number(active), id);
    res.json(db.prepare("SELECT id,name,email,role,phone,address,active FROM users WHERE id=?").get(id));
  });
  app.delete("/api/users/:id", authenticate, authorize("admin"), (req, res, next) => {
    const id = Number(req.params.id);
    if (!db.prepare("SELECT id FROM users WHERE id=?").get(id)) return next(notFound("User"));
    db.prepare("UPDATE users SET active=0 WHERE id=?").run(id);
    res.status(204).send();
  });

  app.get("/api/suppliers", authenticate, (_req, res) => {
    res.json(db.prepare("SELECT s.*,u.name,u.email FROM suppliers s JOIN users u ON u.id=s.user_id ORDER BY s.id").all());
  });

  app.get("/api/categories", authenticate, (_req, res) => {
    res.json(db.prepare("SELECT * FROM categories ORDER BY name").all());
  });
  app.post("/api/categories", authenticate, authorize("admin"), (req, res, next) => {
    if (!req.body.name?.trim()) return next(badRequest("Category name is required"));
    try {
      const result = db.prepare("INSERT INTO categories (name,description) VALUES (?,?)").run(req.body.name.trim(), req.body.description || null);
      res.status(201).json(db.prepare("SELECT * FROM categories WHERE id=?").get(Number(result.lastInsertRowid)));
    } catch (error) { next(error.code === "SQLITE_CONSTRAINT_UNIQUE" ? badRequest("Category already exists") : error); }
  });

  app.get("/api/products", (req, res) => {
    const supplierId = req.query.supplierId ? Number(req.query.supplierId) : null;
    const rows = supplierId
      ? db.prepare("SELECT p.*,c.name category_name,i.quantity FROM products p JOIN categories c ON c.id=p.category_id JOIN inventory i ON i.product_id=p.id WHERE p.supplier_id=? AND p.active=1").all(supplierId)
      : db.prepare("SELECT p.*,c.name category_name,i.quantity FROM products p JOIN categories c ON c.id=p.category_id JOIN inventory i ON i.product_id=p.id WHERE p.active=1").all();
    res.json(rows);
  });
  app.get("/api/products/:id", (req, res, next) => {
    const product = db.prepare("SELECT p.*,c.name category_name,i.quantity FROM products p JOIN categories c ON c.id=p.category_id JOIN inventory i ON i.product_id=p.id WHERE p.id=?").get(Number(req.params.id));
    if (!product) return next(notFound("Product"));
    res.json(product);
  });
  app.post("/api/products", authenticate, authorize("admin", "supplier"), (req, res, next) => {
    try {
      const { supplierId, categoryId, name, description, unit = "kg", price, lowStockThreshold = 10, quantity = 0 } = req.body;
      if (!Number.isInteger(supplierId) || !Number.isInteger(categoryId) || !name?.trim()) throw badRequest("supplierId, categoryId and name are required");
      if (!Number.isFinite(Number(price)) || Number(price) < 0) throw badRequest("Price cannot be negative");
      if (!Number.isInteger(quantity) || quantity < 0) throw badRequest("Quantity cannot be negative");
      if (!db.prepare("SELECT id FROM suppliers WHERE id=?").get(supplierId)) throw badRequest("Supplier not found");
      if (!db.prepare("SELECT id FROM categories WHERE id=?").get(categoryId)) throw badRequest("Category not found");
      const create = () => runTransaction(db, () => {
        const result = db.prepare("INSERT INTO products (supplier_id,category_id,name,description,unit,price,low_stock_threshold) VALUES (?,?,?,?,?,?,?)")
          .run(supplierId, categoryId, name.trim(), description || null, unit, Number(price), Number(lowStockThreshold));
        const id = Number(result.lastInsertRowid);
        db.prepare("INSERT INTO inventory (product_id,quantity) VALUES (?,?)").run(id, quantity);
        db.prepare("INSERT INTO inventory_transactions (product_id,user_id,type,quantity,previous_quantity,resulting_quantity,note) VALUES (?,?,?,?,?,?,?)")
          .run(id, req.user.id, "IN", quantity, 0, quantity, "Initial stock");
        return id;
      });
      res.status(201).json(db.prepare("SELECT p.*,i.quantity FROM products p JOIN inventory i ON i.product_id=p.id WHERE p.id=?").get(create()));
    } catch (error) { next(error); }
  });
  app.put("/api/products/:id", authenticate, authorize("admin", "supplier"), (req, res, next) => {
    const id = Number(req.params.id);
    const product = db.prepare("SELECT * FROM products WHERE id=?").get(id);
    if (!product) return next(notFound("Product"));
    if (req.body.price !== undefined && (!Number.isFinite(Number(req.body.price)) || Number(req.body.price) < 0)) return next(badRequest("Price cannot be negative"));
    db.prepare("UPDATE products SET name=COALESCE(?,name),description=COALESCE(?,description),unit=COALESCE(?,unit),price=COALESCE(?,price),low_stock_threshold=COALESCE(?,low_stock_threshold),category_id=COALESCE(?,category_id) WHERE id=?")
      .run(req.body.name ?? null, req.body.description ?? null, req.body.unit ?? null, req.body.price === undefined ? null : Number(req.body.price), req.body.lowStockThreshold ?? null, req.body.categoryId ?? null, id);
    res.json(db.prepare("SELECT p.*,i.quantity FROM products p JOIN inventory i ON i.product_id=p.id WHERE p.id=?").get(id));
  });
  app.delete("/api/products/:id", authenticate, authorize("admin", "supplier"), (req, res, next) => {
    const id = Number(req.params.id);
    if (!db.prepare("SELECT id FROM products WHERE id=?").get(id)) return next(notFound("Product"));
    db.prepare("UPDATE products SET active=0 WHERE id=?").run(id);
    res.status(204).send();
  });

  app.get("/api/inventory", authenticate, authorize("admin", "supplier"), (_req, res) => {
    res.json(db.prepare("SELECT p.id,p.name,p.low_stock_threshold,i.quantity,i.updated_at,(i.quantity < p.low_stock_threshold) AS low_stock FROM inventory i JOIN products p ON p.id=i.product_id ORDER BY p.id").all());
  });
  app.post("/api/inventory/:productId/adjust", authenticate, authorize("admin", "supplier"), (req, res, next) => {
    const productId = Number(req.params.productId);
    const { quantity, type = "ADJUST", note } = req.body;
    if (!Number.isInteger(quantity) || quantity === 0) return next(badRequest("Adjustment quantity must be a non-zero integer"));
    if (!["IN", "OUT", "ADJUST"].includes(type)) return next(badRequest("Invalid transaction type"));
    const row = db.prepare("SELECT i.quantity FROM inventory i JOIN products p ON p.id=i.product_id WHERE p.id=?").get(productId);
    if (!row) return next(notFound("Inventory"));
    const resulting = type === "OUT" ? row.quantity - Math.abs(quantity) : type === "IN" ? row.quantity + Math.abs(quantity) : row.quantity + quantity;
    if (resulting < 0) return next(badRequest("Adjustment would create negative inventory"));
    runTransaction(db, () => {
      db.prepare("UPDATE inventory SET quantity=?,updated_at=CURRENT_TIMESTAMP WHERE product_id=?").run(resulting, productId);
      db.prepare("INSERT INTO inventory_transactions (product_id,user_id,type,quantity,previous_quantity,resulting_quantity,note) VALUES (?,?,?,?,?,?,?)")
        .run(productId, req.user.id, type, quantity, row.quantity, resulting, note || null);
    });
    res.json(db.prepare("SELECT * FROM inventory WHERE product_id=?").get(productId));
  });
  app.get("/api/inventory/:productId/transactions", authenticate, authorize("admin", "supplier"), (req, res) => {
    res.json(db.prepare("SELECT * FROM inventory_transactions WHERE product_id=? ORDER BY id DESC").all(Number(req.params.productId)));
  });

  app.post("/api/orders", authenticate, authorize("customer"), async (req, res, next) => {
    try {
      validateOrderItems(req.body.items);
      if (!req.body.deliveryAddress?.trim()) throw badRequest("Delivery address is required");
      const idempotencyKey = String(req.headers["idempotency-key"] || req.body.idempotencyKey || "").trim();
      const scopeKey = idempotencyKey ? `${req.user.id}:${idempotencyKey}` : null;
      if (scopeKey) {
        const existing = db.prepare("SELECT order_id FROM idempotency_requests WHERE scope_key=?").get(scopeKey);
        if (existing) return res.status(200).json(db.prepare("SELECT * FROM orders WHERE id=?").get(existing.order_id));
      }
      const prepared = req.body.items.map((item) => {
        const product = db.prepare("SELECT p.*,i.quantity FROM products p JOIN inventory i ON i.product_id=p.id WHERE p.id=? AND p.active=1").get(item.productId);
        if (!product) throw badRequest(`Product ${item.productId} not found`);
        if (product.quantity < item.quantity) throw badRequest(`Insufficient stock for ${product.name}`);
        return { ...item, unitPrice: product.price, supplierId: product.supplier_id };
      });
      const supplierIds = [...new Set(prepared.map((item) => item.supplierId))];
      if (supplierIds.length !== 1) throw badRequest("All items must come from the same supplier");
      const totals = calculateOrderTotals(prepared, req.body.deliveryFee);
      let coordinates = null;
      try {
        coordinates = await geocodeAddress(req.body.deliveryAddress);
      } catch {
        coordinates = null;
      }
      const createOrder = () => runTransaction(db, () => {
        const result = db.prepare("INSERT INTO orders (customer_id,supplier_id,status,delivery_address,latitude,longitude,subtotal,delivery_fee,total) VALUES (?,?,?,?,?,?,?,?,?)")
          .run(req.user.id, supplierIds[0], "pending", req.body.deliveryAddress.trim(), coordinates?.latitude || null, coordinates?.longitude || null, totals.subtotal, totals.deliveryFee, totals.total);
        const orderId = Number(result.lastInsertRowid);
        const insertItem = db.prepare("INSERT INTO order_items (order_id,product_id,quantity,unit_price,subtotal) VALUES (?,?,?,?,?)");
        prepared.forEach((item) => insertItem.run(orderId, item.productId, item.quantity, item.unitPrice, item.quantity * item.unitPrice));
        db.prepare("INSERT INTO deliveries (order_id,status) VALUES (?, 'pending')").run(orderId);
        db.prepare("INSERT INTO payments (order_id,provider,amount,currency,status) VALUES (?, 'xendit', ?, 'PHP', 'pending')").run(orderId, totals.total);
        if (scopeKey) db.prepare("INSERT INTO idempotency_requests (scope_key,order_id) VALUES (?,?)").run(scopeKey, orderId);
        return orderId;
      });
      const orderId = createOrder();
      res.status(201).json(db.prepare("SELECT * FROM orders WHERE id=?").get(orderId));
    } catch (error) { next(error); }
  });

  app.get("/api/orders", authenticate, (req, res) => {
    let rows;
    if (req.user.role === "customer") rows = db.prepare("SELECT * FROM orders WHERE customer_id=? ORDER BY id DESC").all(req.user.id);
    else if (req.user.role === "supplier") rows = db.prepare("SELECT o.* FROM orders o JOIN suppliers s ON s.id=o.supplier_id WHERE s.user_id=? ORDER BY o.id DESC").all(req.user.id);
    else rows = db.prepare("SELECT * FROM orders ORDER BY id DESC").all();
    res.json(rows);
  });
  app.get("/api/orders/:id", authenticate, (req, res, next) => {
    const order = db.prepare("SELECT * FROM orders WHERE id=?").get(Number(req.params.id));
    if (!order) return next(notFound("Order"));
    if (req.user.role === "customer" && order.customer_id !== req.user.id) return next(forbidden());
    if (req.user.role === "supplier") {
      const supplier = db.prepare("SELECT id FROM suppliers WHERE user_id=?").get(req.user.id);
      if (!supplier || order.supplier_id !== supplier.id) return next(forbidden());
    }
    const items = db.prepare("SELECT oi.*,p.name FROM order_items oi JOIN products p ON p.id=oi.product_id WHERE oi.order_id=?").all(order.id);
    res.json({ ...order, items });
  });
  app.patch("/api/orders/:id/status", authenticate, authorize("admin", "supplier", "delivery", "customer"), (req, res, next) => {
    const id = Number(req.params.id);
    const order = db.prepare("SELECT * FROM orders WHERE id=?").get(id);
    if (!order) return next(notFound("Order"));
    if (!req.body.status) return next(badRequest("Status is required"));
    if (req.user.role === "customer" && (req.body.status !== "cancelled" || order.customer_id !== req.user.id)) return next(forbidden());
    if (req.user.role === "supplier") {
      const supplier = db.prepare("SELECT id FROM suppliers WHERE user_id=?").get(req.user.id);
      if (!supplier || order.supplier_id !== supplier.id) return next(forbidden());
    }
    const nextStatus = transitionOrder(order.status, req.body.status);
    try {
      runTransaction(db, () => {
      db.prepare("UPDATE orders SET status=?,rejection_reason=?,updated_at=CURRENT_TIMESTAMP WHERE id=?").run(nextStatus, req.body.rejectionReason || null, id);
      if (nextStatus === "confirmed") {
        const items = db.prepare("SELECT * FROM order_items WHERE order_id=?").all(id);
        const inventory = db.prepare("SELECT quantity FROM inventory WHERE product_id=?");
        const updateInventory = db.prepare("UPDATE inventory SET quantity=?,updated_at=CURRENT_TIMESTAMP WHERE product_id=?");
        const transaction = db.prepare("INSERT INTO inventory_transactions (product_id,user_id,type,quantity,previous_quantity,resulting_quantity,note) VALUES (?,?,?,?,?,?,?)");
        items.forEach((item) => {
          const previous = inventory.get(item.product_id).quantity;
          if (previous < item.quantity) throw badRequest("Insufficient stock during confirmation");
          const resulting = previous - item.quantity;
          updateInventory.run(resulting, item.product_id);
          transaction.run(item.product_id, req.user.id, "OUT", item.quantity, previous, resulting, `Order ${id} confirmed`);
        });
      }
      db.prepare("UPDATE deliveries SET status=? WHERE order_id=?").run(nextStatus === "delivered" ? "delivered" : nextStatus === "in_transit" ? "in_transit" : "pending", id);
      });
    } catch (error) { return next(error); }
    res.json(db.prepare("SELECT * FROM orders WHERE id=?").get(id));
  });
  app.delete("/api/orders/:id", authenticate, authorize("customer", "admin"), (req, res, next) => {
    const id = Number(req.params.id);
    const order = db.prepare("SELECT * FROM orders WHERE id=?").get(id);
    if (!order) return next(notFound("Order"));
    if (req.user.role === "customer" && order.customer_id !== req.user.id) return next(forbidden());
    if (!["pending", "rejected", "cancelled"].includes(order.status)) return next(badRequest("Only pending or rejected orders can be deleted"));
    db.prepare("DELETE FROM orders WHERE id=?").run(id);
    res.status(204).send();
  });

  app.get("/api/deliveries", authenticate, (req, res, next) => {
    let rows;
    if (req.user.role === "admin") {
      rows = db.prepare("SELECT d.*,o.customer_id,o.supplier_id,o.delivery_address,o.status order_status FROM deliveries d JOIN orders o ON o.id=d.order_id ORDER BY d.id").all();
    } else if (req.user.role === "supplier") {
      const supplier = db.prepare("SELECT id FROM suppliers WHERE user_id=?").get(req.user.id);
      if (!supplier) return next(forbidden());
      rows = db.prepare("SELECT d.*,o.customer_id,o.supplier_id,o.delivery_address,o.status order_status FROM deliveries d JOIN orders o ON o.id=d.order_id WHERE o.supplier_id=? ORDER BY d.id").all(supplier.id);
    } else if (req.user.role === "customer") {
      rows = db.prepare("SELECT d.*,o.delivery_address,o.status order_status FROM deliveries d JOIN orders o ON o.id=d.order_id WHERE o.customer_id=? ORDER BY d.id").all(req.user.id);
    } else if (req.user.role === "delivery") {
      rows = db.prepare("SELECT d.*,o.delivery_address,o.status order_status FROM deliveries d JOIN orders o ON o.id=d.order_id WHERE d.personnel_id=? ORDER BY d.id").all(req.user.id);
    } else {
      return next(forbidden());
    }
    res.json(rows);
  });
  app.patch("/api/deliveries/:orderId/assign", authenticate, authorize("admin", "supplier"), (req, res, next) => {
    const orderId = Number(req.params.orderId);
    const personnelId = Number(req.body.personnelId);
    if (!Number.isInteger(personnelId)) return next(badRequest("personnelId is required"));
    if (!db.prepare("SELECT id FROM users WHERE id=? AND role='delivery' AND active=1").get(personnelId)) return next(badRequest("Valid delivery personnel required"));
    if (!db.prepare("SELECT id FROM deliveries WHERE order_id=?").get(orderId)) return next(notFound("Delivery"));
    db.prepare("UPDATE deliveries SET personnel_id=?,status='assigned',assigned_at=CURRENT_TIMESTAMP WHERE order_id=?").run(personnelId, orderId);
    db.prepare("UPDATE orders SET status='assigned',updated_at=CURRENT_TIMESTAMP WHERE id=?").run(orderId);
    res.json(db.prepare("SELECT * FROM deliveries WHERE order_id=?").get(orderId));
  });
  app.patch("/api/deliveries/:orderId/status", authenticate, authorize("admin", "delivery"), (req, res, next) => {
    const orderId = Number(req.params.orderId);
    const delivery = db.prepare("SELECT * FROM deliveries WHERE order_id=?").get(orderId);
    if (!delivery) return next(notFound("Delivery"));
    if (req.user.role === "delivery" && delivery.personnel_id !== req.user.id) return next(forbidden());
    if (!["picked_up", "in_transit", "delivered", "failed"].includes(req.body.status)) return next(badRequest("Invalid delivery status"));
    runTransaction(db, () => {
      db.prepare("UPDATE deliveries SET status=?,delivered_at=? WHERE order_id=?")
        .run(req.body.status, req.body.status === "delivered" ? new Date().toISOString() : null, orderId);
      if (req.body.status === "delivered") db.prepare("UPDATE orders SET status='delivered',updated_at=CURRENT_TIMESTAMP WHERE id=?").run(orderId);
    });
    res.json(db.prepare("SELECT d.*,o.status order_status FROM deliveries d JOIN orders o ON o.id=d.order_id WHERE d.order_id=?").get(orderId));
  });

  app.get("/api/payments/online/status", authenticate, authorize("admin"), (_req, res) => {
    res.json({
      provider: "Xendit",
      integrationStatus: xenditConfigured() ? "configured" : "not_configured",
      mode: xenditMode(),
      configured: xenditConfigured(),
      webhookConfigured: xenditWebhookConfigured()
    });
  });
  app.get("/api/payments/online", authenticate, authorize("admin"), (req, res) => {
    const limit = Math.min(Math.max(Number(req.query.limit) || 50, 1), 100);
    const page = Math.max(Number(req.query.page) || 1, 1);
    const offset = (page - 1) * limit;
    const total = db.prepare("SELECT COUNT(*) count FROM payments").get().count;
    const records = db.prepare("SELECT id,order_id,provider,provider_reference,amount,currency,status,checkout_url,created_at,updated_at FROM payments ORDER BY id DESC LIMIT ? OFFSET ?").all(limit, offset);
    res.json({ records, pagination: { page, limit, total, totalPages: Math.ceil(total / limit) } });
  });
  app.get("/api/payments", authenticate, authorize("admin"), (_req, res) => res.json(db.prepare("SELECT id,order_id,provider,provider_reference,amount,currency,status,checkout_url,created_at,updated_at FROM payments ORDER BY id").all()));
  app.post("/api/payments/:orderId/request", authenticate, authorize("customer", "admin"), async (req, res, next) => {
    const orderId = Number(req.params.orderId);
    const order = db.prepare("SELECT * FROM orders WHERE id=?").get(orderId);
    if (!order) return next(notFound("Order"));
    if (req.user.role === "customer" && order.customer_id !== req.user.id) return next(forbidden());
    const payment = db.prepare("SELECT * FROM payments WHERE order_id=?").get(orderId);
    if (payment.status === "paid") return res.json({ reference: payment.provider_reference, amount: payment.amount, currency: payment.currency, status: "paid", checkoutUrl: null, testMode: false });
    if (payment.provider_reference && payment.checkout_url && payment.status === "pending") {
      return res.status(201).json({ reference: payment.provider_reference, amount: payment.amount, currency: payment.currency, status: "pending", checkoutUrl: payment.checkout_url, testMode: false });
    }
    try {
      const invoice = await createXenditInvoice(order, payment);
      db.prepare("UPDATE payments SET provider_reference=?,checkout_url=?,status='pending',updated_at=CURRENT_TIMESTAMP WHERE order_id=?")
        .run(invoice.providerReference, invoice.checkoutUrl, orderId);
      res.status(201).json({ reference: invoice.externalId, providerReference: invoice.providerReference, amount: order.total, currency: "PHP", status: "pending", checkoutUrl: invoice.checkoutUrl, testMode: false });
    } catch (error) {
      if (error.status) return next(new HttpError(error.status, error.message, error.code));
      return next(error);
    }
  });
  app.post("/api/payments/webhook", (req, res) => {
    const configuredToken = process.env.XENDIT_WEBHOOK_TOKEN;
    const signature = req.headers["x-callback-token"] || req.headers["x-xendit-signature"] || req.headers["x-webhook-signature"];
    if (process.env.NODE_ENV === "production" && !configuredToken) {
      return res.status(503).json({ error: "Payment webhook verification is not configured", code: "WEBHOOK_NOT_CONFIGURED" });
    }
    if (configuredToken && signature !== configuredToken) return res.status(401).json({ error: "Invalid webhook signature", code: "UNAUTHORIZED" });
    const reference = req.body?.reference || req.body?.external_id;
    const statusMap = { paid: "paid", succeeded: "paid", success: "paid", failed: "failed", cancelled: "cancelled", expired: "expired" };
    const status = statusMap[String(req.body?.status || "").toLowerCase()];
    if (!reference || !status) return res.status(400).json({ error: "Valid payment reference and status are required", code: "VALIDATION_ERROR" });
    const payment = db.prepare("SELECT * FROM payments WHERE provider_reference=?").get(reference);
    if (!payment) return res.status(404).json({ error: "Payment not found", code: "NOT_FOUND" });
    if (req.body?.amount !== undefined && Number(req.body.amount) !== Number(payment.amount)) {
      return res.status(400).json({ error: "Payment amount does not match the order", code: "VALIDATION_ERROR" });
    }
    if (payment.status === "paid" && status === "paid") {
      return res.status(200).json({ received: true, reference, status: "paid", duplicate: true });
    }
    db.prepare("UPDATE payments SET status=?,updated_at=CURRENT_TIMESTAMP WHERE id=?").run(status, payment.id);
    res.status(200).json({ received: true, reference, status });
  });

  app.get("/api/reports/summary", authenticate, authorize("admin", "supplier"), (req, res) => {
    const productCount = db.prepare("SELECT COUNT(*) count FROM products WHERE active=1").get().count;
    const orderCount = db.prepare("SELECT COUNT(*) count FROM orders").get().count;
    const revenue = db.prepare("SELECT COALESCE(SUM(total),0) total FROM orders WHERE status='delivered'").get().total;
    const lowStock = db.prepare("SELECT COUNT(*) count FROM inventory i JOIN products p ON p.id=i.product_id WHERE i.quantity < p.low_stock_threshold").get().count;
    res.json({ productCount, orderCount, deliveredRevenue: revenue, lowStockCount: lowStock });
  });

  app.get("/api/external/geocode", authenticate, async (req, res, next) => {
    try { res.json(await geocodeAddress(String(req.query.address || ""))); }
    catch (error) { next(badRequest(error.message)); }
  });
  app.post("/api/external/route", authenticate, async (req, res, next) => {
    try {
      res.json(await calculateRoute(req.body.from, req.body.to));
    } catch (error) { next(badRequest(error.message)); }
  });

  app.get("/architecture", (_req, res) => res.sendFile("architecture.html", { root: "docs" }));
  app.get("/architecture/", (_req, res) => res.sendFile("architecture.html", { root: "docs" }));
  app.get("/compare", (_req, res) => res.sendFile("compare.html", { root: "public" }));
  app.use("/screenshots", express.static("docs/screenshots"));
  app.use(express.static("public"));
  app.get("/", (_req, res) => res.sendFile("index.html", { root: "public" }));
  app.use((_req, res) => res.status(404).json({ error: "Route not found", code: "NOT_FOUND" }));
  app.use(errorHandler);
  return app;
}
