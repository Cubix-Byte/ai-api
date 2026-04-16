import { Router } from "express";
import { convertContent } from "../../controllers/v1/contentConversion.controller";

const router = Router();

// Log route registration
console.error("🔍 [ROUTES] Registering /content-conversion/convert route");

// Convert content (handles all three types: generatePresentationOrPDF, generateSessions, generateVideoScript)
router.post(
  "/convert",
  (req, res, next) => {
    console.error(
      "🔍 [ROUTES] /content-conversion/convert route handler called"
    );
    console.error("🔍 [ROUTES] Request method:", req.method);
    console.error("🔍 [ROUTES] Request path:", req.path);
    console.error(
      "🔍 [ROUTES] Request body:",
      JSON.stringify(req.body, null, 2)
    );
    next();
  },
  convertContent
);

export default router;
