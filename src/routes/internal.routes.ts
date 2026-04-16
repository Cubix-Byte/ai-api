import { Router } from "express";
import * as internalController from "../controllers/v1/internal.controller";
import { ROUTES } from "../utils/constants/routes";

const router = Router();

// Internal health check
router.get(
  ROUTES.INTERNAL_ROUTES.SUBROUTES.HEALTH,
  internalController.internalHealthCheck
);

// AI API status
router.get("/status", internalController.getAIStatus);

export default router;
