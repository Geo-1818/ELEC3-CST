import { Router } from "express";
import { authenticate } from "../middleware/auth.js";
import { createSuppliersController } from "../controllers/suppliersController.js";

export function createSuppliersRouter(db) {
  const router = Router();
  router.get("/", authenticate, createSuppliersController(db).list);
  return router;
}
