import { calculateRoute, geocodeAddress } from "../services/externalService.js";
import { badRequest } from "../utils/errors.js";

export function createExternalController() {
  return {
    async geocode(req, res, next) {
      try { res.json(await geocodeAddress(String(req.query.address || ""))); }
      catch (error) { next(badRequest(error.message)); }
    },
    async route(req, res, next) {
      try { res.json(await calculateRoute(req.body.from, req.body.to)); }
      catch (error) { next(badRequest(error.message)); }
    }
  };
}
