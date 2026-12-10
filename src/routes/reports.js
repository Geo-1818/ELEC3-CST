import { Router } from "express";
import { authenticate, authorize } from "../middleware/auth.js";
import { createReportsController } from "../controllers/reportsController.js";

export function createReportsRouter(db) {
  const router = Router();
  router.get("/summary", authenticate, authorize("admin", "supplier"), createReportsController(db).summary);
  return router;
}
