import express from "express";
import cors from "cors";
import helmet from "helmet";
import jwt from "jsonwebtoken";
import bcrypt from "bcryptjs";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { authenticate, authorize } from "./middleware/auth.js";
import { errorHandler } from "./middleware/error.js";
import { requestLogger } from "./middleware/logger.js";
import { badRequest, notFound, forbidden } from "./utils/errors.js";
import { validateOrderItems, calculateOrderTotals, transitionOrder } from "./services/orderService.js";
import { geocodeAddress, calculateRoute } from "./services/externalService.js";
import { runTransaction } from "./db/database.js";
import { validate } from "./middleware/validate.js";
import { createXenditInvoice, verifyXenditToken } from "./services/paymentService.js";
import { attachOrderAudit, orderEvents } from "./services/auditService.js";

function buildDailyReport(db, date) {
  const orders = db.prepare("SELECT o.*,p.status payment_status FROM orders o LEFT JOIN payments p ON p.order_id=o.id WHERE substr(o.created_at,1,10)=?").all(date);
  const kilos = db.prepare("SELECT COALESCE(SUM(oi.quantity),0) total FROM order_items oi JOIN orders o ON o.id=oi.order_id WHERE substr(o.created_at,1,10)=?").get(date).total;
  const byStatus = {};
  for (const order of orders) byStatus[order.status] = (byStatus[order.status] || 0) + 1;
  return {
    date,
    orderCount: orders.length,
    totalKilos: Number(kilos),
    revenue: orders.reduce((sum, order) => sum + Number(order.total || 0), 0),
    paid: orders.filter((order) => order.payment_status === "paid").length,
    unpaid: orders.filter((order) => order.payment_status !== "paid").length,
    byStatus
  };
}

export function createApp(db) {
  attachOrderAudit(db);
  const app = express();
  app.disable("x-powered-by");
  app.use(helmet({ contentSecurityPolicy: false }));
  app.use(cors());
  app.use(requestLogger);
  app.use(express.json({ limit: "1mb" }));
  app.use(express.urlencoded({ extended: true }));

  app.get("/api/health", (_req, res) => res.json({ status: "ok", service: "fish-supplier-tracker" }));

  app.post("/api/auth/register", validate({
    name: { required: true, type: "string", minLength: 2 },
    email: { required: true, type: "string" },
    password: { required: true, type: "string", minLength: 8 }
  }), (req, res, next) => {
    try {
      const { name, email, password, role = "customer", phone, address } = req.body;
      if (!name || !email || typeof password !== "string" || password.length < 8) throw badRequest("Name, email and an 8-character password are required");
      if (!["admin", "supplier", "customer", "delivery"].includes(role)) throw badRequest("Invalid role");
      if (db.prepare("SELECT id FROM users WHERE email=?").get(email.toLowerCase().trim())) {
        const error = badRequest("Email is already registered"); error.status = 409; error.code = "DUPLICATE_EMAIL"; throw error;
      }
      const result = db.prepare("INSERT INTO users (name,email,password_hash,role,phone,address) VALUES (?,?,?,?,?,?)")
        .run(name.trim(), email.toLowerCase().trim(), bcrypt.hashSync(password, 10), role, phone || null, address || null);
      const user = db.prepare("SELECT id,name,email,role FROM users WHERE id=?").get(Number(result.lastInsertRowid));
      if (role === "supplier") db.prepare("INSERT INTO suppliers (user_id,business_name,address,phone) VALUES (?,?,?,?)")
        .run(user.id, `${name}'s Fish Supply`, address || null, phone || null);
      const secret = process.env.JWT_SECRET || (process.env.NODE_ENV === "test" ? "test-only-secret" : "");
      if (!secret) throw new Error("JWT_SECRET is missing");
      const token = jwt.sign({ id: user.id, role: user.role }, secret, { expiresIn: process.env.JWT_EXPIRES_IN || "8h" });
      res.status(201).json({ token, user });
    } catch (error) { next(error); }
  });

  app.post("/api/auth/login", validate({
    email: { required: true, type: "string" },
    password: { required: true, type: "string" }
  }), (req, res, next) => {
    try {
      const { email, password } = req.body;
      if (!email || !password) throw badRequest("Email and password are required");
      const user = db.prepare("SELECT * FROM users WHERE email=? AND active=1").get(email.toLowerCase().trim());
      if (!user || !bcrypt.compareSync(password, user.password_hash)) throw badRequest("Invalid email or password");
      const secret = process.env.JWT_SECRET || (process.env.NODE_ENV === "test" ? "test-only-secret" : "");
      if (!secret) throw new Error("JWT_SECRET is missing");
      const token = jwt.sign({ id: user.id, role: user.role }, secret, { expiresIn: process.env.JWT_EXPIRES_IN || "8h" });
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
  app.put("/api/users/:id", authenticate, authorize("admin"), validate({
    name: { type: "string", minLength: 2 },
    phone: { type: "string" },
    address: { type: "string" },
    role: { enum: ["admin", "supplier", "customer", "delivery"] }
  }), (req, res, next) => {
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
  app.post("/api/categories", authenticate, authorize("admin"), validate({ name: { required: true, type: "string", minLength: 2 } }), (req, res, next) => {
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
  app.post("/api/products", authenticate, authorize("admin", "supplier"), validate({
    name: { required: true, type: "string", minLength: 2 },
    categoryId: { required: true, type: "number" },
    supplierId: { required: true, type: "number" },
    price: { required: true, type: "number", min: 0 }
  }), (req, res, next) => {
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
    } catch (error) {
      if (error?.code === "SQLITE_CONSTRAINT_UNIQUE") {
        const conflict = badRequest("Duplicate product"); conflict.status = 409; conflict.code = "DUPLICATE_PRODUCT"; return next(conflict);
      }
      next(error);
    }
  });
  app.put("/api/products/:id", authenticate, authorize("admin", "supplier"), validate({
    name: { type: "string", minLength: 2 },
    price: { type: "number", min: 0 }
  }), (req, res, next) => {
    const id = Number(req.params.id);
    const product = db.prepare("SELECT * FROM products WHERE id=?").get(id);
    if (!product) return next(notFound("Product"));
    if (req.user.role === "supplier") {
      const supplier = db.prepare("SELECT id FROM suppliers WHERE user_id=?").get(req.user.id);
      if (!supplier || supplier.id !== product.supplier_id) return next(forbidden());
    }
    if (req.body.price !== undefined && (!Number.isFinite(Number(req.body.price)) || Number(req.body.price) < 0)) return next(badRequest("Price cannot be negative"));
    db.prepare("UPDATE products SET name=COALESCE(?,name),description=COALESCE(?,description),unit=COALESCE(?,unit),price=COALESCE(?,price),low_stock_threshold=COALESCE(?,low_stock_threshold),category_id=COALESCE(?,category_id) WHERE id=?")
      .run(req.body.name ?? null, req.body.description ?? null, req.body.unit ?? null, req.body.price === undefined ? null : Number(req.body.price), req.body.lowStockThreshold ?? null, req.body.categoryId ?? null, id);
    res.json(db.prepare("SELECT p.*,i.quantity FROM products p JOIN inventory i ON i.product_id=p.id WHERE p.id=?").get(id));
  });
  app.delete("/api/products/:id", authenticate, authorize("admin", "supplier"), (req, res, next) => {
    const id = Number(req.params.id);
    const product = db.prepare("SELECT * FROM products WHERE id=?").get(id);
    if (!product) return next(notFound("Product"));
    if (req.user.role === "supplier") {
      const supplier = db.prepare("SELECT id FROM suppliers WHERE user_id=?").get(req.user.id);
      if (!supplier || supplier.id !== product.supplier_id) return next(forbidden());
    }
    db.prepare("UPDATE products SET active=0 WHERE id=?").run(id);
    res.status(204).send();
  });

  app.get("/api/inventory", authenticate, authorize("admin", "supplier"), (_req, res) => {
    res.json(db.prepare("SELECT p.id,p.name,p.low_stock_threshold,i.quantity,i.updated_at,(i.quantity < p.low_stock_threshold) AS low_stock FROM inventory i JOIN products p ON p.id=i.product_id ORDER BY p.id").all());
  });
  app.post("/api/inventory/:productId/adjust", authenticate, authorize("admin", "supplier"), validate({
    quantity: { required: true, type: "number" },
    type: { enum: ["IN", "OUT", "ADJUST"] }
  }), (req, res, next) => {
    const productId = Number(req.params.productId);
    const { quantity, type = "ADJUST", note } = req.body;
    const numericQuantity = Number(quantity);
    if (!Number.isFinite(numericQuantity) || numericQuantity === 0) return next(badRequest("Adjustment quantity must be a non-zero number"));
    if (!["IN", "OUT", "ADJUST"].includes(type)) return next(badRequest("Invalid transaction type"));
    const row = db.prepare("SELECT i.quantity FROM inventory i JOIN products p ON p.id=i.product_id WHERE p.id=?").get(productId);
    if (!row) return next(notFound("Inventory"));
    if (req.user.role === "supplier") {
      const owned = db.prepare("SELECT p.id FROM products p JOIN suppliers s ON s.id=p.supplier_id WHERE p.id=? AND s.user_id=?").get(productId, req.user.id);
      if (!owned) return next(forbidden());
    }
    const resulting = type === "OUT" ? row.quantity - Math.abs(numericQuantity) : type === "IN" ? row.quantity + Math.abs(numericQuantity) : row.quantity + numericQuantity;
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

  app.post("/api/orders", authenticate, authorize("customer"), validate({
    deliveryAddress: { required: true, type: "string", minLength: 5 },
    deliveryFee: { type: "number", min: 0 },
    items: { required: true, array: true }
  }), (req, res, next) => {
    try {
      validateOrderItems(req.body.items);
      if (!req.body.deliveryAddress?.trim()) throw badRequest("Delivery address is required");
      const prepared = req.body.items.map((item) => {
        item.quantity = Number(item.quantity);
        if (!Number.isFinite(item.quantity) || item.quantity < 0.5) throw badRequest("Quantity must be at least 0.5 kg");
        const product = db.prepare("SELECT p.*,i.quantity FROM products p JOIN inventory i ON i.product_id=p.id WHERE p.id=? AND p.active=1").get(item.productId);
        if (!product) throw badRequest(`Product ${item.productId} not found`);
        if (product.quantity < item.quantity) throw badRequest(`Insufficient stock for ${product.name}`);
        return { ...item, unitPrice: product.price, supplierId: product.supplier_id };
      });
      const supplierIds = [...new Set(prepared.map((item) => item.supplierId))];
      if (supplierIds.length !== 1) throw badRequest("All items must come from the same supplier");
      const totals = calculateOrderTotals(prepared, req.body.deliveryFee);
      let coordinates = null;
      let route = null;
      const createOrder = () => runTransaction(db, () => {
        const orderCode = `FSH-${crypto.randomBytes(3).toString("hex").toUpperCase()}`;
        const result = db.prepare("INSERT INTO orders (customer_id,supplier_id,status,order_code,delivery_address,latitude,longitude,subtotal,delivery_fee,total) VALUES (?,?,?,?,?,?,?,?,?,?)")
          .run(req.user.id, supplierIds[0], "pending", orderCode, req.body.deliveryAddress.trim(), coordinates?.latitude || null, coordinates?.longitude || null, totals.subtotal, totals.deliveryFee, totals.total);
        const orderId = Number(result.lastInsertRowid);
        const insertItem = db.prepare("INSERT INTO order_items (order_id,product_id,quantity,unit_price,subtotal) VALUES (?,?,?,?,?)");
        prepared.forEach((item) => insertItem.run(orderId, item.productId, item.quantity, item.unitPrice, item.quantity * item.unitPrice));
        const suggestedFee = route ? Math.max(totals.deliveryFee, Math.round(route.distanceKm * 18)) : totals.deliveryFee;
        db.prepare("INSERT INTO deliveries (order_id,status,distance_km,estimated_minutes,suggested_fee) VALUES (?, 'pending', ?, ?, ?)").run(orderId, route?.distanceKm || null, route?.estimatedMinutes || null, suggestedFee);
        db.prepare("INSERT INTO payments (order_id,provider,amount,currency,status) VALUES (?, 'xendit', ?, 'PHP', 'pending')").run(orderId, totals.total);
        orderEvents.emit("order.created", { userId: req.user.id, orderId, orderCode });
        return orderId;
      });
      geocodeAddress(req.body.deliveryAddress).then((result) => {
        coordinates = result;
        return calculateRoute(
          { latitude: 16.0433, longitude: 120.3331 },
          { latitude: coordinates.latitude, longitude: coordinates.longitude }
        ).then((routeResult) => { route = routeResult; }).catch(() => {});
      }).then(() => {
        const orderId = createOrder();
        res.status(201).json(db.prepare("SELECT * FROM orders WHERE id=?").get(orderId));
      }).catch(() => {
        const orderId = createOrder();
        res.status(201).json(db.prepare("SELECT * FROM orders WHERE id=?").get(orderId));
      });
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
    const payment = db.prepare("SELECT provider_reference,provider_invoice_id,status,amount,currency,checkout_url,updated_at FROM payments WHERE order_id=?").get(order.id);
    const delivery = db.prepare("SELECT * FROM deliveries WHERE order_id=?").get(order.id);
    const history = db.prepare("SELECT * FROM order_status_history WHERE order_id=? ORDER BY id").all(order.id);
    res.json({ ...order, items, payment, delivery, statusHistory: history });
  });
  app.patch("/api/orders/:id/status", authenticate, authorize("admin", "supplier", "delivery", "customer"), validate({
    status: { required: true, enum: ["pending","confirmed","rejected","preparing","ready","assigned","in_transit","delivered","cancelled"] }
  }), (req, res, next) => {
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
      db.prepare("INSERT INTO order_status_history (order_id,from_status,to_status,changed_by,reason) VALUES (?,?,?,?,?)")
        .run(id, order.status, nextStatus, req.user.id, req.body.rejectionReason || null);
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

  app.get("/api/deliveries", authenticate, (req, res) => {
    const rows = req.user.role === "delivery"
      ? db.prepare("SELECT d.*,o.delivery_address,o.status order_status FROM deliveries d JOIN orders o ON o.id=d.order_id WHERE d.personnel_id=? ORDER BY d.id").all(req.user.id)
      : req.user.role === "supplier"
        ? db.prepare("SELECT d.*,o.delivery_address,o.status order_status FROM deliveries d JOIN orders o ON o.id=d.order_id JOIN suppliers s ON s.id=o.supplier_id WHERE s.user_id=? ORDER BY d.id").all(req.user.id)
        : db.prepare("SELECT d.*,o.delivery_address,o.status order_status FROM deliveries d JOIN orders o ON o.id=d.order_id ORDER BY d.id").all();
    res.json(rows);
  });
  app.patch("/api/deliveries/:orderId/assign", authenticate, authorize("admin", "supplier"), validate({
    personnelId: { required: true, type: "number" }
  }), (req, res, next) => {
    const orderId = Number(req.params.orderId);
    const personnelId = Number(req.body.personnelId);
    if (!Number.isInteger(personnelId)) return next(badRequest("personnelId is required"));
    if (!db.prepare("SELECT id FROM users WHERE id=? AND role='delivery' AND active=1").get(personnelId)) return next(badRequest("Valid delivery personnel required"));
    if (!db.prepare("SELECT id FROM deliveries WHERE order_id=?").get(orderId)) return next(notFound("Delivery"));
    db.prepare("UPDATE deliveries SET personnel_id=?,status='assigned',assigned_at=CURRENT_TIMESTAMP WHERE order_id=?").run(personnelId, orderId);
    db.prepare("UPDATE orders SET status='assigned',updated_at=CURRENT_TIMESTAMP WHERE id=?").run(orderId);
    res.json(db.prepare("SELECT * FROM deliveries WHERE order_id=?").get(orderId));
  });

  app.patch("/api/deliveries/:orderId/status", authenticate, authorize("admin", "supplier", "delivery"), validate({
    status: { required: true, enum: ["assigned", "picked_up", "in_transit", "delivered", "failed"] }
  }), (req, res, next) => {
    const orderId = Number(req.params.orderId);
    const delivery = db.prepare("SELECT * FROM deliveries WHERE order_id=?").get(orderId);
    if (!delivery) return next(notFound("Delivery"));
    if (req.user.role === "delivery" && delivery.personnel_id !== req.user.id) return next(forbidden());
    runTransaction(db, () => {
      db.prepare("UPDATE deliveries SET status=?, delivered_at=? WHERE order_id=?")
        .run(req.body.status, req.body.status === "delivered" ? new Date().toISOString() : null, orderId);
      db.prepare("INSERT INTO delivery_status_history (delivery_id,from_status,to_status,changed_by) VALUES (?,?,?,?)")
        .run(delivery.id, delivery.status, req.body.status, req.user.id);
      db.prepare("UPDATE orders SET status=?,updated_at=CURRENT_TIMESTAMP WHERE id=?")
        .run(req.body.status === "delivered" ? "delivered" : req.body.status === "in_transit" ? "in_transit" : "assigned", orderId);
    });
    res.json(db.prepare("SELECT * FROM deliveries WHERE order_id=?").get(orderId));
  });

  app.get("/api/payments", authenticate, authorize("admin", "supplier"), (_req, res) => res.json(db.prepare("SELECT * FROM payments ORDER BY id").all()));
  app.get("/api/payments/balances", authenticate, authorize("admin", "supplier"), (req, res) => {
    const supplierFilter = req.user.role === "supplier"
      ? "WHERE s.user_id=?"
      : "";
    const params = req.user.role === "supplier" ? [req.user.id] : [];
    const rows = db.prepare(`
      SELECT s.id supplier_id,s.business_name,
        COALESCE(SUM(o.total),0) total_ordered,
        COALESCE(SUM(CASE WHEN p.status='paid' THEN p.amount ELSE 0 END),0) total_paid,
        COALESCE(SUM(CASE WHEN p.status!='paid' THEN o.total ELSE 0 END),0) outstanding
      FROM suppliers s
      LEFT JOIN orders o ON o.supplier_id=s.id
      LEFT JOIN payments p ON p.order_id=o.id
      ${supplierFilter}
      GROUP BY s.id,s.business_name
      ORDER BY s.business_name
    `).all(...params);
    res.json(rows);
  });
  app.post("/api/payments/:orderId/request", authenticate, authorize("customer", "admin"), (req, res, next) => {
    (async () => {
      try {
        const orderId = Number(req.params.orderId);
        const order = db.prepare("SELECT * FROM orders WHERE id=?").get(orderId);
        if (!order) return next(notFound("Order"));
        if (req.user.role === "customer" && order.customer_id !== req.user.id) return next(forbidden());
        let payment = db.prepare("SELECT * FROM payments WHERE order_id=?").get(orderId);
        const reference = payment?.provider_reference || `FSH-PAY-${crypto.randomBytes(6).toString("hex").toUpperCase()}`;
        if (process.env.XENDIT_SECRET_KEY) {
          const invoice = await createXenditInvoice({ amount: order.total, reference, description: `FishTrack ${order.order_code || orderId}` });
          db.prepare("UPDATE payments SET provider_invoice_id=?,provider_reference=?,checkout_url=?,status='pending',amount=?,updated_at=CURRENT_TIMESTAMP WHERE order_id=?")
            .run(invoice.id, reference, invoice.checkoutUrl, order.total, orderId);
          payment = db.prepare("SELECT * FROM payments WHERE order_id=?").get(orderId);
          return res.status(201).json({ reference, invoiceId: invoice.id, amount: order.total, currency: "PHP", status: "pending", checkoutUrl: invoice.checkoutUrl, testMode: true });
        }
        db.prepare("UPDATE payments SET provider_reference=?,checkout_url=?,status='pending',amount=?,updated_at=CURRENT_TIMESTAMP WHERE order_id=?")
          .run(reference, `/api/payments/test-checkout/${reference}`, order.total, orderId);
        res.status(201).json({ reference, amount: order.total, currency: "PHP", status: "pending", checkoutUrl: `/api/payments/test-checkout/${reference}`, testMode: true, provider: "LOCAL_DEMO" });
      } catch (error) { next(error); }
    })();
  });
  app.get("/api/payments/test-checkout/:reference", authenticate, authorize("admin"), (req, res) => {
    if (process.env.XENDIT_SECRET_KEY) return res.status(403).json({ error: "Local demo checkout is disabled when Xendit is configured", code: "FORBIDDEN" });
    const payment = db.prepare("SELECT * FROM payments WHERE provider_reference=?").get(req.params.reference);
    if (!payment) return res.status(404).json({ error: "Payment reference not found", code: "NOT_FOUND" });
    res.type("html").send(`<!doctype html><html><head><meta name="viewport" content="width=device-width"><title>TEST / DEMO Checkout</title></head><body style="font-family:sans-serif;max-width:420px;margin:40px auto"><h1>TEST / DEMO Checkout</h1><p><strong>Test mode - no real money</strong></p><p>Reference: ${payment.provider_reference}</p><p>Amount: PHP ${payment.amount.toFixed(2)}</p><form method="post" action="/api/payments/test-checkout/${payment.provider_reference}/complete"><button>Mark TEST payment paid</button></form></body></html>`);
  });
  app.post("/api/payments/test-checkout/:reference/complete", authenticate, authorize("admin"), (req, res, next) => {
    if (process.env.XENDIT_SECRET_KEY) return next(forbidden("Local demo checkout is disabled"));
    const payment = db.prepare("SELECT * FROM payments WHERE provider_reference=?").get(req.params.reference);
    if (!payment) return next(notFound("Payment"));
    if (payment.status !== "paid") {
      db.prepare("UPDATE payments SET status='paid',updated_at=CURRENT_TIMESTAMP WHERE id=?").run(payment.id);
      db.prepare("UPDATE orders SET paid_amount=? WHERE id=?").run(payment.amount, payment.order_id);
    }
    res.json({ received: true, reference: req.params.reference, status: "paid", testMode: true });
  });
  app.post("/api/payments/webhook", (req, res) => {
    const configuredToken = process.env.XENDIT_WEBHOOK_TOKEN;
    if (!verifyXenditToken(req.headers["x-callback-token"], configuredToken)) {
      return res.status(401).json({ error: "Invalid webhook token", code: "UNAUTHORIZED" });
    }
    const eventId = String(req.body?.id || req.body?.invoice_id || "");
    const reference = req.body?.external_id || req.body?.reference || req.body?.invoice_id;
    if (!reference) return res.status(400).json({ error: "Payment reference is required", code: "VALIDATION_ERROR" });
    const payment = db.prepare("SELECT * FROM payments WHERE provider_reference=? OR provider_invoice_id=?").get(reference, reference);
    if (!payment) return res.status(404).json({ error: "Payment not found", code: "NOT_FOUND" });
    if (eventId && db.prepare("SELECT id FROM payments WHERE provider_event_id=?").get(eventId)) {
      return res.status(200).json({ received: true, duplicate: true, reference, status: payment.status });
    }
    const eventStatus = String(req.body?.status || "").toUpperCase();
    const status = eventStatus === "PAID" ? "paid" : eventStatus === "EXPIRED" ? "expired" : eventStatus === "FAILED" ? "failed" : null;
    if (!status) return res.status(200).json({ received: true, ignoredStatus: eventStatus });
    runTransaction(db, () => {
      db.prepare("UPDATE payments SET status=?,provider_event_id=?,updated_at=CURRENT_TIMESTAMP WHERE id=?").run(status, eventId || null, payment.id);
      if (status === "paid") db.prepare("UPDATE orders SET paid_amount=? WHERE id=?").run(payment.amount, payment.order_id);
    });
    res.status(200).json({ received: true, reference, status });
  });

  app.get("/api/reports/summary", authenticate, authorize("admin", "supplier"), (req, res) => {
    const productCount = db.prepare("SELECT COUNT(*) count FROM products WHERE active=1").get().count;
    const orderCount = db.prepare("SELECT COUNT(*) count FROM orders").get().count;
    const revenue = db.prepare("SELECT COALESCE(SUM(total),0) total FROM orders WHERE status='delivered'").get().total;
    const lowStock = db.prepare("SELECT COUNT(*) count FROM inventory i JOIN products p ON p.id=i.product_id WHERE i.quantity < p.low_stock_threshold").get().count;
    res.json({ productCount, orderCount, deliveredRevenue: revenue, lowStockCount: lowStock });
  });

  app.get("/api/reports/daily.csv", authenticate, authorize("admin", "supplier"), (req, res, next) => {
    try {
      const date = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.date || "")) ? req.query.date : new Date().toISOString().slice(0, 10);
      const report = buildDailyReport(db, date);
      const csv = [
        "metric,value",
        `date,"${date}"`,
        `order_count,${report.orderCount}`,
        `total_kilos,${report.totalKilos}`,
        `revenue,${report.revenue}`,
        `paid,${report.paid}`,
        `unpaid,${report.unpaid}`,
        ...Object.entries(report.byStatus).map(([status, count]) => `status_${status},${count}`)
      ].join("\n");
      const exportDir = path.join(process.cwd(), "docs");
      fs.mkdirSync(exportDir, { recursive: true });
      fs.writeFileSync(path.join(exportDir, "daily-summary.csv"), csv, "utf8");
      res.setHeader("Content-Type", "text/csv; charset=utf-8");
      res.setHeader("Content-Disposition", `attachment; filename="daily-${date}.csv"`);
      res.send(csv);
    } catch (error) { next(error); }
  });
  app.get("/api/reports/daily", authenticate, authorize("admin", "supplier"), (req, res) => {
    const date = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.date || "")) ? req.query.date : new Date().toISOString().slice(0, 10);
    res.json(buildDailyReport(db, date));
  });

  app.get("/api/external/geocode", authenticate, async (req, res, next) => {
    try { res.json(await geocodeAddress(String(req.query.address || ""))); }
    catch (error) { next(badRequest(error.message)); }
  });
  app.post("/api/external/route", authenticate, validate({
    from: { required: true },
    to: { required: true }
  }), async (req, res, next) => {
    try {
      res.json(await calculateRoute(req.body.from, req.body.to));
    } catch (error) { next(badRequest(error.message)); }
  });

  app.use("/architecture", express.static("docs"));
  app.get("/compare", (_req, res) => res.sendFile("compare.html", { root: "docs" }));
  app.use(express.static("public"));
  app.get("/", (_req, res) => res.sendFile("index.html", { root: "public" }));
  app.use((_req, res) => res.status(404).json({ error: "Route not found", code: "NOT_FOUND" }));
  app.use(errorHandler);
  return app;
}
