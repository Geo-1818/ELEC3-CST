import { Router } from "express";
import { authenticate, authorize } from "../middleware/auth.js";
import { createReportsController } from "../controllers/reportsController.js";

export function createReportsRouter(db) {
  const router = Router();
  const controller = createReportsController(db);
  router.get("/summary", authenticate, authorize("admin", "supplier"), controller.summary);
  router.get("/fish-price-outlook", authenticate, authorize("admin", "supplier"), controller.fishPriceOutlook);
  router.get("/harvest-and-season", authenticate, authorize("admin", "supplier"), controller.harvestAndSeason);
  router.get("/orders.csv", authenticate, authorize("admin", "supplier"), controller.ordersCsv);
  return router;
}
