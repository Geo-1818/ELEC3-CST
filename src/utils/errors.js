export class HttpError extends Error {
  constructor(status, message, code = "HTTP_ERROR") {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export const badRequest = (message) => new HttpError(400, message, "VALIDATION_ERROR");
export const unauthorized = (message = "Authentication required") =>
  new HttpError(401, message, "UNAUTHORIZED");
export const forbidden = (message = "Insufficient permissions") =>
  new HttpError(403, message, "FORBIDDEN");
export const notFound = (resource = "Record") =>
  new HttpError(404, `${resource} not found`, "NOT_FOUND");
