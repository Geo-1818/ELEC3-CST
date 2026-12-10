import bcrypt from "bcryptjs";
import { runTransaction } from "../db/database.js";
import { badRequest, notFound } from "../utils/errors.js";

export function createUsersController(db) {
  return {
    list(_req, res) {
      res.json(db.prepare("SELECT id,name,email,role,phone,address,active,created_at FROM users ORDER BY id").all());
    },
    create(req, res, next) {
      try {
        const { name, email, password, role, phone, address, businessName } = req.body || {};
        if (typeof name !== "string" || !name.trim() || typeof email !== "string" || !email.trim() || typeof password !== "string" || password.length < 8) {
          throw badRequest("Name, email and an 8-character password are required");
        }
        if (!["admin", "supplier", "customer", "delivery"].includes(role)) throw badRequest("Valid role is required");
        const normalizedEmail = email.toLowerCase().trim();
        const normalizedPhone = typeof phone === "string" && phone.trim() ? phone.trim() : null;
        const normalizedAddress = typeof address === "string" && address.trim() ? address.trim() : null;
        const userId = runTransaction(db, () => {
          if (db.prepare("SELECT id FROM users WHERE email=?").get(normalizedEmail)) throw badRequest("Email is already registered");
          const result = db.prepare("INSERT INTO users (name,email,password_hash,role,phone,address) VALUES (?,?,?,?,?,?)")
            .run(name.trim(), normalizedEmail, bcrypt.hashSync(password, 10), role, normalizedPhone, normalizedAddress);
          const id = Number(result.lastInsertRowid);
          if (role === "supplier") {
            const supplierName = typeof businessName === "string" && businessName.trim()
              ? businessName.trim()
              : `${name.trim()}'s Fish Supply`;
            db.prepare("INSERT INTO suppliers (user_id,business_name,address,phone) VALUES (?,?,?,?)")
              .run(id, supplierName, normalizedAddress, normalizedPhone);
          }
          return id;
        });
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
