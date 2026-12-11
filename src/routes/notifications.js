import { Router } from "express";
import { authenticate } from "../middleware/auth.js";
import { createNotificationsController } from "../controllers/notificationsController.js";

export function createNotificationsRouter(db) {
  const router = Router();
  const controller = createNotificationsController(db);
  router.use(authenticate);
  router.get("/", controller.list);
  router.patch("/read-all", controller.markAllRead);
  router.patch("/:id/read", controller.markRead);
  return router;
}
