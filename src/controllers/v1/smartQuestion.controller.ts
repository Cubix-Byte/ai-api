import { Request, Response, NextFunction } from "express";
import {
  sendSuccessResponse,
  sendErrorResponse,
  HttpStatusCodes,
} from "../../utils/shared-lib-imports";
import { smartQuestionService } from "../../services/smartQuestion.service";
import { storageApiService } from "../../services/storageApi.service";
import { QuestionType } from "../../types/question.types";
import {
  SmartQuestionRequest,
  StreamingQuestionChunk,
} from "../../types/smartQuestion.types";
import {
  validateSmartQuestionRequest,
  validateFileId,
  rateLimitQuestionGeneration,
  validateStreamingContentType,
  corsStreamingHeaders,
  logAIRequest,
  handleStreamingError,
} from "../../middlewares/smartQuestion.middleware";

/**
 * Set up Server-Sent Events headers for streaming responses
 */
function setupSSEHeaders(res: Response): void {
  res.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache",
    Connection: "keep-alive",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "Cache-Control",
  });
}

/**
 * Generate questions from uploaded file with streaming response
 * POST /ai/smart-stream-generate
 */
export const smartStreamGenerate = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const {
      fileId,
      customPrompt,
      questionType,
      options,
    }: SmartQuestionRequest = req.body;

    // Extract totalMarks, subjectName, and difficulty from options only
    // Convert totalMarks to number (handle string conversion for production)
    const rawTotalMarks = options?.totalMarks;
    const totalMarks =
      rawTotalMarks !== undefined && rawTotalMarks !== null
        ? typeof rawTotalMarks === "string"
          ? parseInt(rawTotalMarks, 10)
          : Number(rawTotalMarks)
        : undefined;
    const subjectName = options?.subjectName;
    const difficulty = options?.difficulty;

    // Ensure options object contains these values for service (with converted number)
    const optionsWithFields = {
      ...options,
      totalMarks:
        totalMarks !== undefined && !isNaN(totalMarks)
          ? totalMarks
          : options?.totalMarks,
      subjectName,
      difficulty,
    };

    // Extract authentication token from request headers
    const authToken = req.headers.authorization;
    console.log("🔧 Debug: Auth token received:", authToken);
    if (authToken) {
      // Set the authentication token for storage API requests
      const token = authToken.replace("Bearer ", "");
      console.log(
        "🔧 Debug: Setting storage API token:",
        token.substring(0, 20) + "..."
      );
      storageApiService.setAuthToken(token);
    } else {
      console.log("🔧 Debug: No auth token found in headers");
    }

    // Set up Server-Sent Events headers
    setupSSEHeaders(res);

    // Create the request object
    const request: SmartQuestionRequest = {
      fileId,
      customPrompt,
      questionType,
      options: optionsWithFields,
      totalMarks,
      subjectName,
      difficulty,
    };

    // Generate questions with streaming
    const questionGenerator =
      smartQuestionService.generateSmartQuestions(request);

    for await (const chunk of questionGenerator) {
      const sseData = `data: ${JSON.stringify(chunk)}\n\n`;
      res.write(sseData);

      // Flush the response to ensure immediate delivery
      if (res.flush) {
        res.flush();
      }
    }

    // Send completion signal
    res.write(
      `data: ${JSON.stringify({
        type: "end",
        timestamp: new Date().toISOString(),
      })}\n\n`
    );
    res.end();
  } catch (error: any) {
    console.error("Error in smartStreamGenerate:", error);

    // If headers haven't been sent yet, send error response
    if (!res.headersSent) {
      return sendErrorResponse(
        res,
        "Failed to generate questions: " + (error.message || "Unknown error"),
        HttpStatusCodes.INTERNAL_SERVER_ERROR,
        {}
      );
    } else {
      // If streaming has started, send error via SSE
      const errorChunk: StreamingQuestionChunk = {
        type: "error",
        data: error.message || "Unknown error occurred",
        sessionId: `session_${Date.now()}`,
        timestamp: new Date().toISOString(),
      };

      res.write(`data: ${JSON.stringify(errorChunk)}\n\n`);
      res.end();
    }
  }
};

/**
 * Get vector store statistics
 * GET /ai/vectorstore/stats
 */
export const getVectorStoreStats = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const stats = await smartQuestionService.getVectorStoreStats();

    return sendSuccessResponse(
      res,
      "Vector store statistics retrieved successfully",
      stats
    );
  } catch (error: any) {
    return sendErrorResponse(
      res,
      "Failed to get vector store statistics: " +
        (error.message || "Unknown error"),
      HttpStatusCodes.INTERNAL_SERVER_ERROR,
      {}
    );
  }
};

/**
 * Clean up embeddings for a specific file
 * DELETE /ai/vectorstore/file/:fileId
 */
export const cleanupFileEmbeddings = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const { fileId } = req.params;

    await smartQuestionService.cleanupFileEmbeddings(fileId);

    return sendSuccessResponse(res, "File embeddings cleaned up successfully", {
      fileId,
      cleanedAt: new Date().toISOString(),
    });
  } catch (error: any) {
    return sendErrorResponse(
      res,
      "Failed to cleanup file embeddings: " +
        (error.message || "Unknown error"),
      HttpStatusCodes.INTERNAL_SERVER_ERROR,
      {}
    );
  }
};
