import { runTransaction } from "../db/database.js";
import { badRequest, notFound } from "../utils/errors.js";

export function createProductsController(db) {
  return {
    list(req, res) {
      const supplierId = req.query.supplierId ? Number(req.query.supplierId) : null;
      const rows = supplierId
        ? db.prepare("SELECT p.*,c.name category_name,i.quantity FROM products p JOIN categories c ON c.id=p.category_id JOIN inventory i ON i.product_id=p.id WHERE p.supplier_id=? AND p.active=1").all(supplierId)
        : db.prepare("SELECT p.*,c.name category_name,i.quantity FROM products p JOIN categories c ON c.id=p.category_id JOIN inventory i ON i.product_id=p.id WHERE p.active=1").all();
      res.json(rows);
    },
    get(req, res, next) {
      const product = db.prepare("SELECT p.*,c.name category_name,i.quantity FROM products p JOIN categories c ON c.id=p.category_id JOIN inventory i ON i.product_id=p.id WHERE p.id=?").get(Number(req.params.id));
      if (!product) return next(notFound("Product"));
      res.json(product);
    },
    create(req, res, next) {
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
    },
    update(req, res, next) {
      const id = Number(req.params.id);
      const product = db.prepare("SELECT * FROM products WHERE id=?").get(id);
      if (!product) return next(notFound("Product"));
      if (req.body.price !== undefined && (!Number.isFinite(Number(req.body.price)) || Number(req.body.price) < 0)) return next(badRequest("Price cannot be negative"));
      db.prepare("UPDATE products SET name=COALESCE(?,name),description=COALESCE(?,description),unit=COALESCE(?,unit),price=COALESCE(?,price),low_stock_threshold=COALESCE(?,low_stock_threshold),category_id=COALESCE(?,category_id) WHERE id=?")
        .run(req.body.name ?? null, req.body.description ?? null, req.body.unit ?? null, req.body.price === undefined ? null : Number(req.body.price), req.body.lowStockThreshold ?? null, req.body.categoryId ?? null, id);
      res.json(db.prepare("SELECT p.*,i.quantity FROM products p JOIN inventory i ON i.product_id=p.id WHERE p.id=?").get(id));
    },
    remove(req, res, next) {
      const id = Number(req.params.id);
      if (!db.prepare("SELECT id FROM products WHERE id=?").get(id)) return next(notFound("Product"));
      db.prepare("UPDATE products SET active=0 WHERE id=?").run(id);
      res.status(204).send();
    }
  };
}
