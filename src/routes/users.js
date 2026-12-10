import { Router } from "express";
import { authenticate, authorize } from "../middleware/auth.js";
import { createUsersController } from "../controllers/usersController.js";

export function createUsersRouter(db) {
  const router = Router();
  const controller = createUsersController(db);
  router.get("/", authenticate, authorize("admin"), controller.list);
  router.post("/", authenticate, authorize("admin"), controller.create);
  router.put("/:id", authenticate, authorize("admin"), controller.update);
  router.delete("/:id", authenticate, authorize("admin"), controller.remove);
  return router;
}
