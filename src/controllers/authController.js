import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { authenticate, getJwtSecret } from "../middleware/auth.js";
import { badRequest, notFound } from "../utils/errors.js";

export function createAuthController(db) {
  return {
    register(req, res, next) {
      try {
        const { name, email, password, phone, address } = req.body;
        if (!name || !email || typeof password !== "string" || password.length < 8) throw badRequest("Name, email and an 8-character password are required");
        const role = "customer";
        if (db.prepare("SELECT id FROM users WHERE email=?").get(email.toLowerCase().trim())) throw badRequest("Email is already registered");
        const result = db.prepare("INSERT INTO users (name,email,password_hash,role,phone,address) VALUES (?,?,?,?,?,?)")
          .run(name.trim(), email.toLowerCase().trim(), bcrypt.hashSync(password, 10), role, phone || null, address || null);
        const user = db.prepare("SELECT id,name,email,role FROM users WHERE id=?").get(Number(result.lastInsertRowid));
        if (role === "supplier") db.prepare("INSERT INTO suppliers (user_id,business_name,address,phone) VALUES (?,?,?,?)")
          .run(user.id, `${name}'s Fish Supply`, address || null, phone || null);
        const token = jwt.sign({ id: user.id, role: user.role }, getJwtSecret(), { expiresIn: process.env.JWT_EXPIRES_IN || "8h" });
        res.status(201).json({ token, user });
      } catch (error) { next(error); }
    },
    login(req, res, next) {
      try {
        const { email, password } = req.body;
        if (!email || !password) throw badRequest("Email and password are required");
        const user = db.prepare("SELECT * FROM users WHERE email=? AND active=1").get(email.toLowerCase().trim());
        if (!user || !bcrypt.compareSync(password, user.password_hash)) throw badRequest("Invalid email or password");
        const token = jwt.sign({ id: user.id, role: user.role }, getJwtSecret(), { expiresIn: process.env.JWT_EXPIRES_IN || "8h" });
        res.json({ token, user: { id: user.id, name: user.name, email: user.email, role: user.role } });
      } catch (error) { next(error); }
    },
    logout: [authenticate, (_req, res) => res.json({ message: "Logged out successfully" })],
    me(req, res, next) {
      const user = db.prepare("SELECT id,name,email,role,phone,address FROM users WHERE id=?").get(req.user.id);
      if (!user) return next(notFound("User"));
      res.json({ user });
    }
  };
}
