import { Router } from "express";
import { authenticate, authorize } from "../middleware/auth.js";
import { createPaymentsController } from "../controllers/paymentsController.js";

export function createPaymentsRouter(db) {
  const router = Router();
  const controller = createPaymentsController(db);
  router.get("/online/status", authenticate, authorize("admin"), controller.onlineStatus);
  router.get("/online", authenticate, authorize("admin"), controller.listOnline);
  router.get("/verifications/pending", authenticate, authorize("admin"), controller.pendingVerifications);
  router.get("/", authenticate, authorize("admin"), controller.list);
  router.post("/:orderId/proof", authenticate, authorize("customer"), controller.submitProof);
  router.post("/:orderId/verify", authenticate, authorize("admin"), controller.verify);
  router.post("/:orderId/refund", authenticate, authorize("admin"), controller.refund);
  router.post("/:orderId/cash-collection", authenticate, authorize("delivery"), controller.recordCashCollection);
  router.post("/:orderId/request", authenticate, authorize("customer", "admin"), controller.request);
  router.post("/webhook", controller.webhook);
  return router;
}
