import fs from "node:fs/promises";
import path from "node:path";
import { badRequest, forbidden } from "../utils/errors.js";

function roundToCents(value) {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

export function createReportsController(db) {
  return {
    summary(req, res) {
      const productCount = db.prepare("SELECT COUNT(*) count FROM products WHERE active=1").get().count;
      const orderCount = db.prepare("SELECT COUNT(*) count FROM orders").get().count;
      const revenue = db.prepare("SELECT COALESCE(SUM(total),0) total FROM orders WHERE status='delivered'").get().total;
      const lowStock = db.prepare("SELECT COUNT(*) count FROM inventory i JOIN products p ON p.id=i.product_id WHERE i.quantity < p.low_stock_threshold").get().count;
      res.json({ productCount, orderCount, deliveredRevenue: revenue, lowStockCount: lowStock });
    },
    fishPriceOutlook(req, res, next) {
      const highTideUplift = req.query.highTideUplift === undefined ? 10 : Number(req.query.highTideUplift);
      if (!Number.isFinite(highTideUplift) || highTideUplift < 0 || highTideUplift > 50) {
        return next(badRequest("highTideUplift must be a number between 0 and 50"));
      }

      const supplier = req.user.role === "supplier"
        ? db.prepare("SELECT id FROM suppliers WHERE user_id=?").get(req.user.id)
        : null;
      if (req.user.role === "supplier" && !supplier) return next(forbidden());

      const products = db.prepare(`
        SELECT p.id,p.name,p.unit,p.price,c.name AS category_name,
          COALESCE(SUM(CASE WHEN date(o.created_at)>=date('now','-30 days') THEN oi.quantity ELSE 0 END),0) AS recent_quantity,
          COALESCE(SUM(CASE WHEN date(o.created_at)>=date('now','-30 days') THEN oi.unit_price*oi.quantity ELSE 0 END),0) AS recent_value,
          COUNT(DISTINCT CASE WHEN date(o.created_at)>=date('now','-30 days') THEN o.id END) AS recent_order_count,
          COALESCE(SUM(CASE WHEN date(o.created_at)>=date('now','-60 days') AND date(o.created_at)<date('now','-30 days') THEN oi.quantity ELSE 0 END),0) AS previous_quantity,
          COALESCE(SUM(CASE WHEN date(o.created_at)>=date('now','-60 days') AND date(o.created_at)<date('now','-30 days') THEN oi.unit_price*oi.quantity ELSE 0 END),0) AS previous_value,
          COUNT(DISTINCT CASE WHEN date(o.created_at)>=date('now','-60 days') AND date(o.created_at)<date('now','-30 days') THEN o.id END) AS previous_order_count
        FROM products p
        JOIN categories c ON c.id=p.category_id
        LEFT JOIN order_items oi ON oi.product_id=p.id
        LEFT JOIN orders o ON o.id=oi.order_id AND o.status='delivered'
        WHERE p.active=1 AND (? IS NULL OR p.supplier_id=?)
        GROUP BY p.id
        ORDER BY p.name COLLATE NOCASE
      `).all(supplier?.id ?? null, supplier?.id ?? null).map((product) => {
        const recentAvgPrice = product.recent_quantity
          ? product.recent_value / product.recent_quantity
          : null;
        const previousAvgPrice = product.previous_quantity
          ? product.previous_value / product.previous_quantity
          : null;
        const trendPercent = recentAvgPrice !== null && previousAvgPrice !== null && previousAvgPrice > 0
          ? ((recentAvgPrice - previousAvgPrice) / previousAvgPrice) * 100
          : null;
        const boundedTrendPercent = trendPercent === null
          ? 0
          : Math.max(-50, Math.min(50, trendPercent));
        const forecastPrice = Number(product.price) * (1 + boundedTrendPercent / 100) * (1 + highTideUplift / 100);
        const observationCount = product.recent_order_count + product.previous_order_count;
        const confidence = product.recent_order_count >= 5 && product.previous_order_count >= 5
          ? "high"
          : product.recent_order_count >= 2 && product.previous_order_count >= 2
            ? "moderate"
            : "limited";

        return {
          id: product.id,
          name: product.name,
          category: product.category_name,
          unit: product.unit,
          currentPrice: roundToCents(Number(product.price)),
          recentAvgPrice: recentAvgPrice === null ? null : roundToCents(recentAvgPrice),
          previousAvgPrice: previousAvgPrice === null ? null : roundToCents(previousAvgPrice),
          trendPercent: trendPercent === null ? null : roundToCents(trendPercent),
          forecastPrice: roundToCents(forecastPrice),
          recentOrderCount: product.recent_order_count,
          previousOrderCount: product.previous_order_count,
          observationCount,
          confidence
        };
      });

      res.json({
        highTideUplift,
        forecastWindowDays: 30,
        historyWindowDays: 60,
        products
      });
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
          : db.prepare("SELECT id,customer_id,supplier_id,status,delivery_address,subtotal,delivery_fee,total,created_at FROM orders WHERE supplier_id=? ORDER BY id").all(supplier.id);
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
