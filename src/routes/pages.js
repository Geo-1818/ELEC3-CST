import { Router } from "express";
import express from "express";
import { architecture, comparison, home, sitemap } from "../controllers/pagesController.js";

const router = Router();
router.get("/architecture", architecture);
router.get("/architecture/", architecture);
router.get("/compare", comparison);
router.get("/sitemap.xml", sitemap);
router.use("/screenshots", express.static("docs/screenshots"));
router.use(express.static("public"));
router.get("/", home);

export default router;
