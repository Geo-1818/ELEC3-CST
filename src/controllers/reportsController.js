import fs from "node:fs/promises";
import path from "node:path";
import { forbidden } from "../utils/errors.js";

export function createReportsController(db) {
  return {
    summary(req, res) {
      const productCount = db.prepare("SELECT COUNT(*) count FROM products WHERE active=1").get().count;
      const orderCount = db.prepare("SELECT COUNT(*) count FROM orders").get().count;
      const revenue = db.prepare("SELECT COALESCE(SUM(total),0) total FROM orders WHERE status='delivered'").get().total;
      const lowStock = db.prepare("SELECT COUNT(*) count FROM inventory i JOIN products p ON p.id=i.product_id WHERE i.quantity < p.low_stock_threshold").get().count;
      res.json({ productCount, orderCount, deliveredRevenue: revenue, lowStockCount: lowStock });
    },
    async ordersCsv(req, res, next) {
      try {
        const supplier = req.user.role === "supplier"
          ? db.prepare("SELECT id FROM suppliers WHERE user_id=?").get(req.user.id)
          : null;
        if (req.user.role === "supplier" && !supplier) return next(forbidden());
        const columns = ["id", "customer_id", "supplier_id", "status", "delivery_address", "subtotal", "delivery_fee", "total", "created_at"];
        const rows = req.user.role === "admin"
          ? db.prepare("SELECT id,customer_id,supplier_id,status,delivery_address,subtotal,delivery_fee,total,created_at FROM orders ORDER BY id").all()
          : db.prepare(`
            SELECT o.id,o.customer_id,f.assigned_supplier_id supplier_id,o.status,o.delivery_address,
              (SELECT COALESCE(SUM(oi.subtotal),0)
                FROM order_items oi
                JOIN products p ON p.id=oi.product_id
                JOIN order_supplier_fulfillments item_f
                  ON item_f.order_id=oi.order_id AND item_f.supplier_id=p.supplier_id
                WHERE oi.order_id=o.id AND item_f.assigned_supplier_id=f.assigned_supplier_id) AS subtotal,
              CASE WHEN (SELECT COUNT(DISTINCT all_f.assigned_supplier_id) FROM order_supplier_fulfillments all_f
                WHERE all_f.order_id=o.id)=1 THEN o.delivery_fee ELSE 0 END AS delivery_fee,
              (SELECT COALESCE(SUM(oi.subtotal),0)
                FROM order_items oi
                JOIN products p ON p.id=oi.product_id
                JOIN order_supplier_fulfillments item_f
                  ON item_f.order_id=oi.order_id AND item_f.supplier_id=p.supplier_id
                WHERE oi.order_id=o.id AND item_f.assigned_supplier_id=f.assigned_supplier_id)
                + CASE WHEN (SELECT COUNT(DISTINCT all_f.assigned_supplier_id) FROM order_supplier_fulfillments all_f
                  WHERE all_f.order_id=o.id)=1 THEN o.delivery_fee ELSE 0 END AS total,
              o.created_at
            FROM orders o
            JOIN order_supplier_fulfillments f ON f.order_id=o.id
            WHERE f.assigned_supplier_id=?
            GROUP BY o.id,f.assigned_supplier_id
            ORDER BY o.id
          `).all(supplier.id);
        const escapeCell = (value) => `"${String(value ?? "").replaceAll('"', '""')}"`;
        // Array and string methods build escaped CSV; fs/promises writes the download copy asynchronously.
        const csv = [columns.map(escapeCell).join(","), ...rows.map((row) =>
          Object.entries(row).map(([, value]) => escapeCell(value)).join(",")
        )].join("\r\n");
        const exportDirectory = path.resolve("exports");
        await fs.mkdir(exportDirectory, { recursive: true });
        await fs.writeFile(path.join(exportDirectory, "orders.csv"), csv, "utf8");
        res.setHeader("Content-Type", "text/csv; charset=utf-8");
        res.setHeader("Content-Disposition", 'attachment; filename="orders.csv"');
        res.send(csv);
      } catch (error) { next(error); }
    }
  };
}
