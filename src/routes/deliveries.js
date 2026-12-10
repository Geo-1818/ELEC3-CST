import { Router } from "express";
import { authenticate, authorize } from "../middleware/auth.js";
import { createDeliveriesController } from "../controllers/deliveriesController.js";

export function createDeliveriesRouter(db) {
  const router = Router();
  const controller = createDeliveriesController(db);
  router.get("/", authenticate, controller.list);
  router.patch("/:orderId/assign", authenticate, authorize("admin", "supplier"), controller.assign);
  router.patch("/:orderId/status", authenticate, authorize("admin", "delivery"), controller.updateStatus);
  return router;
}
