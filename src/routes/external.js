import { Router } from "express";
import { authenticate } from "../middleware/auth.js";
import { createExternalController } from "../controllers/externalController.js";

export function createExternalRouter() {
  const router = Router();
  const controller = createExternalController();
  router.get("/geocode", authenticate, controller.geocode);
  router.post("/route", authenticate, controller.route);
  return router;
}
