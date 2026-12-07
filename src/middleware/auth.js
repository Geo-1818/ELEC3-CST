import jwt from "jsonwebtoken";
import { unauthorized, forbidden } from "../utils/errors.js";

export function authenticate(req, _res, next) {
  const header = req.headers.authorization;
  if (!header?.startsWith("Bearer ")) return next(unauthorized());
  try {
    const secret = process.env.JWT_SECRET || (process.env.NODE_ENV === "test" ? "test-only-secret" : "");
    if (!secret) throw new Error("JWT_SECRET is missing");
    req.user = jwt.verify(header.slice(7), secret);
    next();
  } catch {
    next(unauthorized("Invalid or expired session"));
  }
}

export function authorize(...roles) {
  return (req, _res, next) => {
    if (!req.user) return next(unauthorized());
    if (!roles.includes(req.user.role)) return next(forbidden());
    next();
  };
}
