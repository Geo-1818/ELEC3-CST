import { Router } from "express";
import { authenticate } from "../middleware/auth.js";
import { createNotificationsController } from "../controllers/notificationsController.js";

export function createNotificationsRouter(db) {
  const router = Router();
  const controller = createNotificationsController(db);
  router.get("/", authenticate, controller.list);
  router.patch("/:id/read", authenticate, controller.markRead);
  return router;
}
