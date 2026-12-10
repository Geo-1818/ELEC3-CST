import { Router } from "express";
import { authenticate, authorize } from "../middleware/auth.js";
import { createOrdersController } from "../controllers/ordersController.js";

export function createOrdersRouter(db) {
  const router = Router();
  const controller = createOrdersController(db);
  router.post("/", authenticate, authorize("customer"), controller.create);
  router.get("/", authenticate, controller.list);
  router.get("/:id", authenticate, controller.get);
  router.patch("/:id/status", authenticate, authorize("admin", "supplier", "delivery", "customer"), controller.updateStatus);
  router.delete("/:id", authenticate, authorize("customer", "admin"), controller.remove);
  return router;
}
