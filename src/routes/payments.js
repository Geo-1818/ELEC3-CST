import { Router } from "express";
import { authenticate, authorize } from "../middleware/auth.js";
import { createPaymentsController } from "../controllers/paymentsController.js";

export function createPaymentsRouter(db) {
  const router = Router();
  const controller = createPaymentsController(db);
  router.get("/online/status", authenticate, authorize("admin"), controller.onlineStatus);
  router.get("/online", authenticate, authorize("admin"), controller.listOnline);
  router.get("/", authenticate, authorize("admin"), controller.list);
  router.post("/:orderId/request", authenticate, authorize("customer", "admin"), controller.request);
  router.post("/webhook", controller.webhook);
  return router;
}
