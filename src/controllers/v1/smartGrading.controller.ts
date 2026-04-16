import { Request, Response, NextFunction } from "express";
import {
  sendSuccessResponse,
  sendErrorResponse,
  HttpStatusCodes,
} from "../../utils/shared-lib-imports";
import { smartGradingService } from "../../services/smartGrading.service";
import {
  GradingRequest,
  AttemptGradingRequest,
} from "../../types/smartGrading.types";

/**
 * Grade a single question
 * POST /ai/api/v1/grading/grade-question
 */
export const gradeQuestion = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const request: GradingRequest = req.body;

    // Validate required fields
    if (
      !request.questionId ||
      !request.questionText ||
      !request.studentAnswer
    ) {
      return sendErrorResponse(
        res,
        "Missing required fields: questionId, questionText, studentAnswer",
        HttpStatusCodes.BAD_REQUEST
      );
    }

    // Note: correctAnswer is optional (only required for MCQs/True-False)
    // Subjective questions (Short/Long Answers) don't need correctAnswer

    if (!request.questionType) {
      return sendErrorResponse(
        res,
        "Missing required field: questionType",
        HttpStatusCodes.BAD_REQUEST
      );
    }

    if (!request.maxMarks || request.maxMarks <= 0) {
      return sendErrorResponse(
        res,
        "maxMarks must be a positive number",
        HttpStatusCodes.BAD_REQUEST
      );
    }

    // Get auth token from headers (for storage API calls)
    const authToken =
      req.headers.authorization?.replace("Bearer ", "") || undefined;

    const result = await smartGradingService.gradeStudentAnswer(
      request,
      authToken
    );

    if (result.success && result.data) {
      return sendSuccessResponse(
        res,
        result.message || "Question graded successfully",
        result.data
      );
    } else {
      return sendErrorResponse(
        res,
        result.message || "Failed to grade question",
        HttpStatusCodes.INTERNAL_SERVER_ERROR,
        { error: result.error }
      );
    }
  } catch (error: any) {
    console.error("Error in gradeQuestion:", error);
    return sendErrorResponse(
      res,
      "Failed to grade question: " + (error.message || "Unknown error"),
      HttpStatusCodes.INTERNAL_SERVER_ERROR,
      {}
    );
  }
};

/**
 * Grade an entire exam attempt
 * POST /ai/api/v1/grading/grade-attempt
 */
export const gradeAttempt = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const request: AttemptGradingRequest = req.body;

    // Validate required fields
    if (!request.attemptId || !request.examId) {
      return sendErrorResponse(
        res,
        "Missing required fields: attemptId, examId",
        HttpStatusCodes.BAD_REQUEST
      );
    }

    if (
      !request.questions ||
      !Array.isArray(request.questions) ||
      request.questions.length === 0
    ) {
      return sendErrorResponse(
        res,
        "Missing or empty questions array",
        HttpStatusCodes.BAD_REQUEST
      );
    }

    // Validate each question
    for (const question of request.questions) {
      if (
        !question.questionId ||
        !question.questionText ||
        question.studentAnswer === undefined ||
        question.studentAnswer === null
      ) {
        return sendErrorResponse(
          res,
          "Each question must have questionId, questionText, and studentAnswer",
          HttpStatusCodes.BAD_REQUEST
        );
      }
      // Allow empty string for studentAnswer (unanswered questions should get 0 marks)
    }

    // Get auth token from headers (for storage API calls)
    const authToken =
      req.headers.authorization?.replace("Bearer ", "") || undefined;

    const result = await smartGradingService.gradeExamAttempt(
      request,
      authToken
    );

    if (result.success && result.data) {
      return sendSuccessResponse(
        res,
        result.message || "Attempt graded successfully",
        result.data
      );
    } else {
      return sendErrorResponse(
        res,
        result.message || "Failed to grade attempt",
        HttpStatusCodes.INTERNAL_SERVER_ERROR,
        { error: result.error }
      );
    }
  } catch (error: any) {
    console.error("Error in gradeAttempt:", error);
    return sendErrorResponse(
      res,
      "Failed to grade attempt: " + (error.message || "Unknown error"),
      HttpStatusCodes.INTERNAL_SERVER_ERROR,
      {}
    );
  }
};
