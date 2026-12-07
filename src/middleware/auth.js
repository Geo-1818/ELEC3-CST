import jwt from "jsonwebtoken";
import { unauthorized, forbidden } from "../utils/errors.js";

export function authenticate(req, _res, next) {
  const header = req.headers.authorization;
  if (!header?.startsWith("Bearer ")) return next(unauthorized());
  try {
    req.user = jwt.verify(header.slice(7), process.env.JWT_SECRET || "development-secret");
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
