import { badRequest } from "../utils/errors.js";

export function validate(schema) {
  return (req, _res, next) => {
    try {
      for (const [field, rule] of Object.entries(schema)) {
        const value = req.body?.[field];
        if (rule.required && (value === undefined || value === null || (typeof value === "string" && !value.trim()))) {
          throw badRequest(`${field} is required`);
        }
        if (value !== undefined && rule.type === "string" && typeof value !== "string") throw badRequest(`${field} must be a string`);
        if (value !== undefined && rule.type === "number" && (!Number.isFinite(Number(value)) || Number(value) < (rule.min ?? -Infinity))) throw badRequest(`${field} is invalid`);
        if (rule.enum && value !== undefined && !rule.enum.includes(value)) throw badRequest(`${field} is invalid`);
        if (rule.minLength && typeof value === "string" && value.length < rule.minLength) throw badRequest(`${field} must be at least ${rule.minLength} characters`);
        if (rule.array && !Array.isArray(value)) throw badRequest(`${field} must be an array`);
      }
      next();
    } catch (error) {
      next(error);
    }
  };
}
