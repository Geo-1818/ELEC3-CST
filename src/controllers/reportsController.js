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
    harvestAndSeason(req, res, next) {
      const supplier = req.user.role === "supplier"
        ? db.prepare("SELECT id FROM suppliers WHERE user_id=?").get(req.user.id)
        : null;
      if (req.user.role === "supplier" && !supplier) return next(forbidden());

      const records = db.prepare(`
        SELECT p.id AS product_id,p.name,p.unit,p.price AS listing_price,
          h.harvest_date,h.quantity,h.catch_difficulty,h.market_price
        FROM harvest_records h
        JOIN products p ON p.id=h.product_id
        WHERE ? IS NULL OR p.supplier_id=?
        ORDER BY h.harvest_date DESC,p.name COLLATE NOCASE
      `).all(supplier?.id ?? null, supplier?.id ?? null);

      const monthMap = new Map();
      const seasonMap = new Map([
        ["Dry season", { totalQuantity: 0, difficultyTotal: 0, priceTotal: 0, recordCount: 0 }],
        ["Wet season", { totalQuantity: 0, difficultyTotal: 0, priceTotal: 0, recordCount: 0 }]
      ]);
      const seasonForMonth = (month) => month >= 5 && month <= 10 ? "Wet season" : "Dry season";
      const monthLabel = (monthKey) => new Date(`${monthKey}-01T00:00:00Z`)
        .toLocaleDateString("en-PH", { month: "short", year: "numeric", timeZone: "UTC" });

      for (const record of records) {
        const monthKey = record.harvest_date.slice(0, 7);
        const month = monthMap.get(monthKey) || {
          month: monthKey,
          label: monthLabel(monthKey),
          products: new Map()
        };
        const product = month.products.get(record.product_id) || {
          productId: record.product_id,
          name: record.name,
          unit: record.unit,
          quantity: 0,
          difficultyTotal: 0,
          priceTotal: 0,
          recordCount: 0
        };
        product.quantity += record.quantity;
        product.difficultyTotal += record.catch_difficulty * record.quantity;
        product.priceTotal += record.market_price * record.quantity;
        product.recordCount += record.quantity;
        month.products.set(record.product_id, product);
        monthMap.set(monthKey, month);

        const season = seasonMap.get(seasonForMonth(Number(monthKey.slice(5, 7))));
        season.totalQuantity += record.quantity;
        season.difficultyTotal += record.catch_difficulty * record.quantity;
        season.priceTotal += record.market_price * record.quantity;
        season.recordCount += record.quantity;
      }

      const monthly = [...monthMap.entries()]
        .sort(([a], [b]) => b.localeCompare(a))
        .map(([, month]) => {
          const products = [...month.products.values()].map((product) => ({
            productId: product.productId,
            name: product.name,
            unit: product.unit,
            quantity: product.quantity,
            averageDifficulty: roundToCents(product.difficultyTotal / product.recordCount),
            averagePrice: roundToCents(product.priceTotal / product.recordCount)
          }));
          const top = products.sort((a, b) => b.quantity - a.quantity)[0];
          return { month: month.month, label: month.label, topFish: top?.name || null, unit: top?.unit || "kg", quantity: top?.quantity || 0, averageDifficulty: top?.averageDifficulty || null, averagePrice: top?.averagePrice || null, products };
        });

      const seasons = [...seasonMap.entries()].map(([name, values]) => ({
        name,
        totalQuantity: values.totalQuantity,
        averageDifficulty: values.recordCount ? roundToCents(values.difficultyTotal / values.recordCount) : null,
        averagePrice: values.recordCount ? roundToCents(values.priceTotal / values.recordCount) : null,
        recordCount: values.recordCount
      }));
      const difficultSeason = seasons
        .filter((season) => season.averageDifficulty !== null)
        .sort((a, b) => b.averageDifficulty - a.averageDifficulty)[0] || null;
      const easySeason = seasons.find((season) => season.name !== difficultSeason?.name && season.averagePrice !== null);
      const priceIncreasePercent = difficultSeason?.averagePrice && easySeason?.averagePrice
        ? roundToCents(((difficultSeason.averagePrice - easySeason.averagePrice) / easySeason.averagePrice) * 100)
        : null;

      res.json({
        monthly,
        seasons,
        difficultSeason: difficultSeason ? {
          name: difficultSeason.name,
          averageDifficulty: difficultSeason.averageDifficulty,
          averagePrice: difficultSeason.averagePrice,
          priceIncreasePercent
        } : null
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
