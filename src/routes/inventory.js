import { Router } from "express";
import { authenticate, authorize } from "../middleware/auth.js";
import { createInventoryController } from "../controllers/inventoryController.js";

export function createInventoryRouter(db) {
  const router = Router();
  const controller = createInventoryController(db);
  router.get("/", authenticate, authorize("admin", "supplier"), controller.list);
  router.post("/:productId/adjust", authenticate, authorize("admin", "supplier"), controller.adjust);
  router.get("/:productId/transactions", authenticate, authorize("admin", "supplier"), controller.transactions);
  return router;
}
