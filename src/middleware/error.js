import { HttpError } from "../utils/errors.js";

export function errorHandler(error, _req, res, _next) {
  const status = error.status || 500;
  const code = error.code || "INTERNAL_ERROR";
  if (status >= 500) console.error(error);
  res.status(status).json({
    error: status >= 500 && !(error instanceof HttpError) ? "An unexpected server error occurred" : error.message,
    code
  });
}
