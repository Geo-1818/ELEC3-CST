import { forbidden } from "../utils/errors.js";

export function createReportsController(db) {
  return {
    summary(req, res) {
      const productCount = db.prepare("SELECT COUNT(*) count FROM products WHERE active=1").get().count;
      const orderCount = db.prepare("SELECT COUNT(*) count FROM orders").get().count;
      const revenue = db.prepare("SELECT COALESCE(SUM(total),0) total FROM orders WHERE status='delivered'").get().total;
      const lowStock = db.prepare("SELECT COUNT(*) count FROM inventory i JOIN products p ON p.id=i.product_id WHERE i.quantity < p.low_stock_threshold").get().count;
      res.json({ productCount, orderCount, deliveredRevenue: revenue, lowStockCount: lowStock });
    }
  };
}
