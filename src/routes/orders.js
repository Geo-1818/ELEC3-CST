import { Router } from "express";
import { authenticate, authorize } from "../middleware/auth.js";
import { createOrdersController } from "../controllers/ordersController.js";

export function createOrdersRouter(db) {
  const router = Router();
  const controller = createOrdersController(db);
  router.post("/", authenticate, authorize("customer"), controller.create);
  router.get("/", authenticate, controller.list);
  router.get("/cancellation-requests", authenticate, authorize("admin"), controller.listCancellationRequests);
  router.post("/:id/cancellation-request", authenticate, authorize("customer"), controller.requestCancellation);
  router.patch("/:id/cancellation-request", authenticate, authorize("admin"), controller.decideCancellation);
  router.get("/:id", authenticate, controller.get);
  router.post("/:id/receipt-confirmation", authenticate, authorize("customer"), controller.confirmReceipt);
  router.patch("/:id/status", authenticate, authorize("admin", "supplier"), controller.updateStatus);
  router.delete("/:id", authenticate, authorize("admin"), controller.remove);
  return router;
}
