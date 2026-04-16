import { Request, Response, NextFunction } from "express";
import {
  sendSuccessResponse,
  sendErrorResponse,
  HttpStatusCodes as SERVER_STATUS_CODES,
} from "../../utils/shared-lib-imports";

/**
 * Internal Controller for AI API
 * Handles microservice-to-microservice communication
 * These endpoints are used by other services to interact with AI API
 */

// Internal health check
export const internalHealthCheck = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    return sendSuccessResponse(res, "AI API Internal Service is running", {
      service: "ai-api-internal",
      timestamp: new Date().toISOString(),
      status: "healthy",
      version: "1.0.0",
      endpoints: {
        questionGeneration: "/ai/smart-stream-generate",
        vectorStoreStats: "/ai/vectorstore/stats",
        cleanupEmbeddings: "/ai/vectorstore/file/:fileId",
      },
    });
  } catch (error: any) {
    return sendErrorResponse(
      res,
      "Internal health check failed",
      SERVER_STATUS_CODES.INTERNAL_SERVER_ERROR,
      { error: error.message }
    );
  }
};

// AI API status check
export const getAIStatus = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    return sendSuccessResponse(res, "AI API status retrieved successfully", {
      service: "ai-api",
      status: "operational",
      timestamp: new Date().toISOString(),
      features: {
        questionGeneration: true,
        vectorStore: true,
        streaming: true,
        fileProcessing: true,
      },
      capabilities: [
        "PDF/DOCX file processing",
        "AI-powered question generation",
        "Vector store operations",
        "Streaming responses",
        "Multiple question types",
      ],
    });
  } catch (error: any) {
    return sendErrorResponse(
      res,
      "Failed to get AI API status",
      SERVER_STATUS_CODES.INTERNAL_SERVER_ERROR,
      { error: error.message }
    );
  }
};
