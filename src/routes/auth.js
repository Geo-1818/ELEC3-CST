import { Router } from "express";
import { authenticate } from "../middleware/auth.js";
import { createAuthController } from "../controllers/authController.js";

export function createAuthRouter(db) {
  const router = Router();
  const controller = createAuthController(db);
  router.post("/register", controller.register);
  router.post("/login", controller.login);
  router.post("/logout", ...controller.logout);
  router.get("/me", authenticate, controller.me);
  return router;
}
