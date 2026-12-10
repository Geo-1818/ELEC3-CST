import { Router } from "express";
import { authenticate, authorize } from "../middleware/auth.js";
import { createCategoriesController } from "../controllers/categoriesController.js";

export function createCategoriesRouter(db) {
  const router = Router();
  const controller = createCategoriesController(db);
  router.get("/", authenticate, controller.list);
  router.post("/", authenticate, authorize("admin"), controller.create);
  return router;
}
