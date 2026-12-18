import express from "express";
import cors from "cors";
import helmet from "helmet";
import { errorHandler } from "./middleware/error.js";
import { requestLogger } from "./middleware/logger.js";
import { createAuthRouter } from "./routes/auth.js";
import { createUsersRouter } from "./routes/users.js";
import { createSuppliersRouter } from "./routes/suppliers.js";
import { createCategoriesRouter } from "./routes/categories.js";
import { createProductsRouter } from "./routes/products.js";
import { createInventoryRouter } from "./routes/inventory.js";
import { createOrdersRouter } from "./routes/orders.js";
import { createDeliveriesRouter } from "./routes/deliveries.js";
import { createPaymentsRouter } from "./routes/payments.js";
import { createReportsRouter } from "./routes/reports.js";
import { createExternalRouter } from "./routes/external.js";
import { createNotificationsRouter } from "./routes/notifications.js";
import { createMapTilesRouter } from "./routes/mapTiles.js";
import healthRouter from "./routes/health.js";
import pagesRouter from "./routes/pages.js";

export function createApp(db) {
  const app = express();
  app.disable("x-powered-by");
  app.use(helmet({ contentSecurityPolicy: false }));
  app.use(cors());
  app.use(requestLogger);
  app.use(express.json({ limit: "1mb" }));
  app.use(express.urlencoded({ extended: true }));

  app.use("/api", healthRouter);
  app.use("/api/auth", createAuthRouter(db));
  app.use("/api/users", createUsersRouter(db));
  app.use("/api/suppliers", createSuppliersRouter(db));
  app.use("/api/categories", createCategoriesRouter(db));
  app.use("/api/products", createProductsRouter(db));
  app.use("/api/inventory", createInventoryRouter(db));
  app.use("/api/orders", createOrdersRouter(db));
  app.use("/api/deliveries", createDeliveriesRouter(db));
  app.use("/api/payments", createPaymentsRouter(db));
  app.use("/api/notifications", createNotificationsRouter(db));
  app.use("/api/map-tiles", createMapTilesRouter());
  app.use("/api/reports", createReportsRouter(db));
  app.use("/api/external", createExternalRouter());
  app.use(pagesRouter);
  app.use((_req, res) => res.status(404).json({ error: "Route not found", code: "NOT_FOUND" }));
  app.use(errorHandler);
  return app;
}
