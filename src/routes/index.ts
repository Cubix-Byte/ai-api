import { Router } from "express";
import questionRoutes from "./v1/questions.routes";
import gradingRoutes from "./v1/grading.routes";
import contentConversionRoutes from "./v1/contentConversion.routes";
import { ROUTES } from "../utils/constants/routes";

// Main router - combines all route modules
const router = Router();

// Health check endpoint
router.get(ROUTES.HEALTH.BASE, (req, res) => {
  res.status(200).json({
    success: true,
    message: "AI API is running",
    timestamp: new Date().toISOString(),
    service: "ai-api",
  });
});

// AI Question Generation routes
console.error("🔍 [ROUTES] Mounting /questions routes");
process.stderr.write("🔍 [ROUTES] Mounting /questions routes (unbuffered)\n");

router.use(
  "/questions",
  (req, res, next) => {
    console.error("🔍 [ROUTES] /questions router matched");
    console.error("🔍 [ROUTES] Request path:", req.path);
    console.error("🔍 [ROUTES] Request method:", req.method);
    console.error("🔍 [ROUTES] Request URL:", req.url);
    process.stderr.write(
      `🔍 [ROUTES] /questions router matched: ${req.method} ${req.path} (unbuffered)\n`
    );
    next();
  },
  questionRoutes
);

// AI Grading routes
router.use("/grading", gradingRoutes);

// Content Conversion routes (upload reference material, convert to presentation/PDF)
console.error("🔍 [ROUTES] Mounting /content-conversion routes");
router.use("/content-conversion", contentConversionRoutes);

export default router;
