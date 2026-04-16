import { Router } from "express";
import {
  generateQuestions,
  categorizeQuestions,
} from "../../controllers/v1/questions.controller";
import { smartStreamGenerate } from "../../controllers/v1/smartQuestion.controller";
import {
  corsStreamingHeaders,
  validateStreamingContentType,
  rateLimitQuestionGeneration,
  validateSmartQuestionRequest,
} from "../../middlewares/smartQuestion.middleware";

const router = Router();

// Log route registration
console.error("🔍 [ROUTES] Registering /questions/generate route");
process.stderr.write(
  "🔍 [ROUTES] Registering /questions/generate route (unbuffered)\n"
);

// OpenAI Vector Store endpoint (uses file_search tool)
router.post(
  "/generate",
  (req, res, next) => {
    console.error("🔍 [ROUTES] /questions/generate route handler called");
    process.stderr.write(
      "🔍 [ROUTES] /questions/generate route handler called (unbuffered)\n"
    );
    next();
  },
  corsStreamingHeaders,
  validateStreamingContentType,
  rateLimitQuestionGeneration,
  validateSmartQuestionRequest,
  generateQuestions
);

// Pinecone Vector Store endpoint (legacy/alternative)
router.post(
  "/smart-generate",
  corsStreamingHeaders,
  validateStreamingContentType,
  rateLimitQuestionGeneration,
  validateSmartQuestionRequest,
  smartStreamGenerate
);

// Question categorization endpoint (AI-powered topic breakdown)
router.post("/categorize", categorizeQuestions);

export default router;
