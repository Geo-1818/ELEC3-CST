import { Router } from "express";
import { authenticate, authorize } from "../middleware/auth.js";
import { createDeliveriesController } from "../controllers/deliveriesController.js";

export function createDeliveriesRouter(db) {
  const router = Router();
  const controller = createDeliveriesController(db);
  router.get("/", authenticate, controller.list);
  router.get("/available-personnel", authenticate, authorize("admin"), controller.availablePersonnel);
  router.patch("/:orderId/assign", authenticate, authorize("admin"), controller.assign);
  router.patch("/:orderId/status", authenticate, authorize("delivery"), controller.updateStatus);
  router.post("/:orderId/proof", authenticate, authorize("delivery"), controller.submitProof);
  router.post("/:orderId/verify", authenticate, authorize("admin"), controller.verifyProof);
  return router;
}
