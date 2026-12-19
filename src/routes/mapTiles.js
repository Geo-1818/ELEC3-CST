import { Router } from "express";
import { HttpError } from "../utils/errors.js";

export function createMapTilesRouter() {
  const router = Router();

  router.get("/:z/:x/:y.png", async (req, res, next) => {
    const z = Number(req.params.z);
    const x = Number(req.params.x);
    const y = Number(req.params.y);
    const maxCoordinate = 2 ** z;
    if (!Number.isInteger(z) || z < 0 || z > 20 ||
        !Number.isInteger(x) || x < 0 || x >= maxCoordinate ||
        !Number.isInteger(y) || y < 0 || y >= maxCoordinate) {
      return next(new HttpError(400, "Invalid map tile coordinates", "VALIDATION_ERROR"));
    }

    const url = new URL(`https://basemaps.cartocdn.com/light_all/${z}/${x}/${y}.png`);
    const apiKey = process.env.CARTO_API_KEY?.trim();
    if (apiKey) url.searchParams.set("api_key", apiKey);

    try {
      const response = await fetch(url, {
        headers: {
          "Accept": "image/png",
          "User-Agent": "FishTrackerCaseStudy/1.0"
        },
        signal: AbortSignal.timeout(5000)
      });
      if (!response.ok) {
        throw new HttpError(502, "Map tile provider unavailable", "MAP_TILE_UNAVAILABLE");
      }
      res.set({
        "Content-Type": response.headers.get("content-type") || "image/png",
        "Cache-Control": "public, max-age=86400"
      });
      res.send(Buffer.from(await response.arrayBuffer()));
    } catch (error) {
      next(error instanceof HttpError ? error : new HttpError(502, "Map tile provider unavailable", "MAP_TILE_UNAVAILABLE"));
    }
  });

  return router;
}
