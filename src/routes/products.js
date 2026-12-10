import { Router } from "express";
import { authenticate, authorize } from "../middleware/auth.js";
import { createProductsController } from "../controllers/productsController.js";

export function createProductsRouter(db) {
  const router = Router();
  const controller = createProductsController(db);
  router.get("/", controller.list);
  router.get("/:id", controller.get);
  router.post("/", authenticate, authorize("admin", "supplier"), controller.create);
  router.put("/:id", authenticate, authorize("admin", "supplier"), controller.update);
  router.delete("/:id", authenticate, authorize("admin", "supplier"), controller.remove);
  return router;
}
