import { runTransaction } from "../db/database.js";
import { badRequest, notFound } from "../utils/errors.js";

export function createInventoryController(db) {
  return {
    list(_req, res) {
      res.json(db.prepare("SELECT p.id,p.name,p.low_stock_threshold,i.quantity,i.updated_at,(i.quantity < p.low_stock_threshold) AS low_stock FROM inventory i JOIN products p ON p.id=i.product_id ORDER BY p.id").all());
    },
    adjust(req, res, next) {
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
    },
    transactions(req, res) {
      res.json(db.prepare("SELECT * FROM inventory_transactions WHERE product_id=? ORDER BY id DESC").all(Number(req.params.productId)));
    }
  };
}
