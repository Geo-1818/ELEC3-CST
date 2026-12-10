import { badRequest } from "../utils/errors.js";

export function createCategoriesController(db) {
  return {
    list(_req, res) {
      res.json(db.prepare("SELECT * FROM categories ORDER BY name").all());
    },
    create(req, res, next) {
      if (!req.body.name?.trim()) return next(badRequest("Category name is required"));
      try {
        const result = db.prepare("INSERT INTO categories (name,description) VALUES (?,?)").run(req.body.name.trim(), req.body.description || null);
        res.status(201).json(db.prepare("SELECT * FROM categories WHERE id=?").get(Number(result.lastInsertRowid)));
      } catch (error) { next(error.code === "SQLITE_CONSTRAINT_UNIQUE" ? badRequest("Category already exists") : error); }
    }
  };
}
