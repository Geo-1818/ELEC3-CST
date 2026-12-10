import bcrypt from "bcryptjs";
import { badRequest, notFound } from "../utils/errors.js";

export function createUsersController(db) {
  return {
    list(_req, res) {
      res.json(db.prepare("SELECT id,name,email,role,phone,address,active,created_at FROM users ORDER BY id").all());
    },
    create(req, res, next) {
      try {
        const { name, email, password, role, phone, address } = req.body;
        if (!name?.trim() || !email?.trim() || typeof password !== "string" || password.length < 8) throw badRequest("Name, email and an 8-character password are required");
        if (!["admin", "supplier", "customer", "delivery"].includes(role)) throw badRequest("Valid role is required");
        if (db.prepare("SELECT id FROM users WHERE email=?").get(email.toLowerCase().trim())) throw badRequest("Email is already registered");
        const result = db.prepare("INSERT INTO users (name,email,password_hash,role,phone,address) VALUES (?,?,?,?,?,?)")
          .run(name.trim(), email.toLowerCase().trim(), bcrypt.hashSync(password, 10), role, phone || null, address || null);
        const userId = Number(result.lastInsertRowid);
        if (role === "supplier") db.prepare("INSERT INTO suppliers (user_id,business_name,address,phone) VALUES (?,?,?,?)")
          .run(userId, `${name.trim()}'s Fish Supply`, address || null, phone || null);
        res.status(201).json(db.prepare("SELECT id,name,email,role,phone,address,active FROM users WHERE id=?").get(userId));
      } catch (error) { next(error); }
    },
    update(req, res, next) {
      const id = Number(req.params.id);
      const existing = db.prepare("SELECT * FROM users WHERE id=?").get(id);
      if (!existing) return next(notFound("User"));
      const { name, phone, address, role, active } = req.body;
      if (role && !["admin", "supplier", "customer", "delivery"].includes(role)) throw badRequest("Invalid role");
      db.prepare("UPDATE users SET name=COALESCE(?,name), phone=COALESCE(?,phone), address=COALESCE(?,address), role=COALESCE(?,role), active=COALESCE(?,active) WHERE id=?")
        .run(name ?? null, phone ?? null, address ?? null, role ?? null, active === undefined ? null : Number(active), id);
      res.json(db.prepare("SELECT id,name,email,role,phone,address,active FROM users WHERE id=?").get(id));
    },
    remove(req, res, next) {
      const id = Number(req.params.id);
      if (!db.prepare("SELECT id FROM users WHERE id=?").get(id)) return next(notFound("User"));
      db.prepare("UPDATE users SET active=0 WHERE id=?").run(id);
      res.status(204).send();
    }
  };
}
