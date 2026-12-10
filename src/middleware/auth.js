import jwt from "jsonwebtoken";
import crypto from "node:crypto";
import { unauthorized, forbidden } from "../utils/errors.js";

const developmentSecret = crypto.randomBytes(32).toString("hex");

export function getJwtSecret() {
  if (process.env.NODE_ENV === "production" && !process.env.JWT_SECRET) {
    throw new Error("JWT_SECRET is required in production");
  }
  return process.env.JWT_SECRET || developmentSecret;
}

export function authenticate(req, _res, next) {
  const header = req.headers.authorization;
  if (!header?.startsWith("Bearer ")) return next(unauthorized());
  try {
    req.user = jwt.verify(header.slice(7), getJwtSecret());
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
