import { Router } from "express";
import * as smartGradingController from "../../controllers/v1/smartGrading.controller";

const router = Router();

// AI Grading Routes
router.post("/grade-question", smartGradingController.gradeQuestion);
router.post("/grade-attempt", smartGradingController.gradeAttempt);

export default router;
