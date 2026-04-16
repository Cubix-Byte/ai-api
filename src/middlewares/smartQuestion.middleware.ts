import { Request, Response, NextFunction } from "express";
import {
  sendErrorResponse,
  HttpStatusCodes,
} from "../utils/shared-lib-imports";

/**
 * Request validation middleware for smart question generation
 */
export const validateSmartQuestionRequest = (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  console.error("🔍 [MIDDLEWARE] validateSmartQuestionRequest called");
  process.stderr.write(
    "🔍 [MIDDLEWARE] validateSmartQuestionRequest called (unbuffered)\n"
  );

  const { fileId, questionType, customPrompt, options } = req.body;

  console.error("🔍 [MIDDLEWARE] Request body:", {
    hasFileId: !!fileId,
    hasQuestionType: !!questionType,
    questionType,
    hasCustomPrompt: !!customPrompt,
    hasOptions: !!options,
  });

  // Validate required fields
  if (!fileId) {
    return sendErrorResponse(
      res,
      "File ID is required",
      HttpStatusCodes.BAD_REQUEST,
      { field: "fileId" }
    );
  }

  const { type, existingQuestions } = req.body as any;
  const isAnalysis =
    typeof type === "string" && type.toLowerCase() === "analysis";

  if (isAnalysis) {
    const hasExisting =
      Array.isArray(existingQuestions) && existingQuestions.length > 0;
    if (!hasExisting) {
      return sendErrorResponse(
        res,
        "For analysis, existingQuestions array is required and must not be empty",
        HttpStatusCodes.BAD_REQUEST,
        { field: "existingQuestions" }
      );
    }
  } else {
    const hasQuestionType =
      Array.isArray(questionType) && questionType.length > 0;
    const hasCustomPrompt =
      typeof customPrompt === "string" && customPrompt.trim().length > 0;
    const hasOptionsMax =
      options &&
      typeof options.maxQuestions === "number" &&
      options.maxQuestions > 0;
    if (!hasQuestionType && !hasCustomPrompt && !hasOptionsMax) {
      return sendErrorResponse(
        res,
        "Provide either questionType array, a customPrompt, or options.maxQuestions",
        HttpStatusCodes.BAD_REQUEST,
        { fields: ["questionType", "customPrompt", "options.maxQuestions"] }
      );
    }
  }

  // Validate question types - accept both lowercase and uppercase
  const validQuestionTypes = [
    // Lowercase versions
    "mcq",
    "mcqs",
    "subjective",
    "fillblanks",
    "fillintheblank",
    "truefalse",
    "shortanswer",
    "longanswer",
    "open",
    "poll",
    "matching",
    "brainstorming",
    // Uppercase versions
    "MCQ",
    "MCQS",
    "SUBJECTIVE",
    "FILLBLANKS",
    "FILLINTHEBLANK",
    "TRUEFALSE",
    "SHORTANSWER",
    "LONGANSWER",
    "OPEN",
    "POLL",
    "MATCHING",
    "BRAINSTORMING",
    // Mixed case versions
    "Fill in the blank",
    "True/False",
    "Short Answer",
    "Long Answer",
    "Fill In The Blank",
    "TRUE/FALSE",
    "SHORT ANSWER",
    "LONG ANSWER",
  ];

  // Normalize and validate question types only when provided
  if (Array.isArray(questionType) && questionType.length > 0) {
    // Normalize question types to lowercase for validation
    const normalizedQuestionTypes = questionType.map((type: string) => {
      const normalized = type
        .toLowerCase()
        .replace(/\s+/g, "") // Remove spaces
        .replace(/\//g, "") // Remove slashes
        .replace(/[^a-z]/g, ""); // Keep only letters

      // Map common variations to standard forms
      if (normalized.includes("mcq")) return "mcq";
      if (normalized.includes("subjective")) return "subjective";
      if (normalized.includes("fill") && normalized.includes("blank"))
        return "fillblanks";
      if (normalized.includes("true") && normalized.includes("false"))
        return "truefalse";
      if (normalized.includes("short") && normalized.includes("answer"))
        return "shortanswer";
      if (normalized.includes("long") && normalized.includes("answer"))
        return "longanswer";
      if (normalized.includes("open")) return "open";
      if (normalized.includes("poll")) return "poll";
      if (normalized.includes("match")) return "matching";
      if (normalized.includes("brainstorm")) return "brainstorming";

      return normalized;
    });

    const invalidTypes = normalizedQuestionTypes.filter(
      (type: string) =>
        ![
          "mcq",
          "mcqs",
          "subjective",
          "fillblanks",
          "truefalse",
          "shortanswer",
          "longanswer",
          "open",
          "poll",
          "matching",
          "brainstorming",
        ].includes(type)
    );

    if (invalidTypes.length > 0) {
      return sendErrorResponse(
        res,
        `Invalid question types: ${invalidTypes.join(", ")}`,
        HttpStatusCodes.BAD_REQUEST,
        { field: "questionType", invalidTypes }
      );
    }
  }

  // Validate options if provided
  if (options) {
    if (
      options.difficulty &&
      !["easy", "medium", "hard"].includes(options.difficulty)
    ) {
      return sendErrorResponse(
        res,
        "Difficulty must be one of: easy, medium, hard",
        HttpStatusCodes.BAD_REQUEST,
        { field: "options.difficulty" }
      );
    }

    if (
      options.maxQuestions &&
      (typeof options.maxQuestions !== "number" ||
        options.maxQuestions < 1 ||
        options.maxQuestions > 50)
    ) {
      return sendErrorResponse(
        res,
        "Max questions must be a number between 1 and 50",
        HttpStatusCodes.BAD_REQUEST,
        { field: "options.maxQuestions" }
      );
    }
  }

  next();
};

/**
 * File ID validation middleware
 */
export const validateFileId = (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  const { fileId } = req.params;

  if (!fileId) {
    return sendErrorResponse(
      res,
      "File ID is required",
      HttpStatusCodes.BAD_REQUEST,
      { field: "fileId" }
    );
  }

  // Basic ObjectId validation (24 hex characters)
  if (!/^[0-9a-fA-F]{24}$/.test(fileId)) {
    return sendErrorResponse(
      res,
      "Invalid file ID format",
      HttpStatusCodes.BAD_REQUEST,
      { field: "fileId" }
    );
  }

  next();
};

/**
 * Rate limiting middleware for question generation
 */
export const rateLimitQuestionGeneration = (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  console.error("🔍 [MIDDLEWARE] rateLimitQuestionGeneration called");
  process.stderr.write(
    "🔍 [MIDDLEWARE] rateLimitQuestionGeneration called (unbuffered)\n"
  );

  // Simple in-memory rate limiting (in production, use Redis)
  const userId = (req as any).user?.id || req.ip;
  const now = Date.now();
  const windowMs = 60 * 1000; // 1 minute window
  const maxRequests = 10; // Max 10 requests per minute

  // Initialize rate limit store if not exists
  if (!global.rateLimitStore) {
    global.rateLimitStore = new Map();
  }

  const userRequests = global.rateLimitStore.get(userId) || [];

  // Remove old requests outside the window
  const validRequests = userRequests.filter(
    (timestamp: number) => now - timestamp < windowMs
  );

  if (validRequests.length >= maxRequests) {
    return sendErrorResponse(
      res,
      "Too many requests. Please try again later.",
      HttpStatusCodes.BAD_REQUEST,
      {
        retryAfter: Math.ceil(windowMs / 1000),
        limit: maxRequests,
        window: windowMs / 1000,
      }
    );
  }

  // Add current request
  validRequests.push(now);
  global.rateLimitStore.set(userId, validRequests);

  next();
};

/**
 * Content-Type validation middleware for streaming endpoints
 */
export const validateStreamingContentType = (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  console.error("🔍 [MIDDLEWARE] validateStreamingContentType called");
  process.stderr.write(
    "🔍 [MIDDLEWARE] validateStreamingContentType called (unbuffered)\n"
  );

  const contentType = req.get("Content-Type");
  console.error("🔍 [MIDDLEWARE] Content-Type:", contentType);

  if (!contentType || !contentType.includes("application/json")) {
    return sendErrorResponse(
      res,
      "Content-Type must be application/json",
      HttpStatusCodes.BAD_REQUEST,
      { expected: "application/json", received: contentType }
    );
  }

  next();
};

/**
 * CORS middleware for streaming endpoints
 */
export const corsStreamingHeaders = (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  console.error("🔍 [MIDDLEWARE] corsStreamingHeaders called");
  process.stderr.write(
    "🔍 [MIDDLEWARE] corsStreamingHeaders called (unbuffered)\n"
  );
  console.error("🔍 [MIDDLEWARE] Request method:", req.method);
  console.error("🔍 [MIDDLEWARE] Request path:", req.path);
  console.error("🔍 [MIDDLEWARE] Request URL:", req.url);

  res.header("Access-Control-Allow-Origin", "*");
  res.header("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.header("Access-Control-Allow-Headers", "Content-Type, Authorization");
  res.header("Access-Control-Max-Age", "86400");

  // Handle preflight requests
  if (req.method === "OPTIONS") {
    res.status(200).end();
    return;
  }

  next();
};

/**
 * Request logging middleware for AI endpoints
 */
export const logAIRequest = (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  const startTime = Date.now();
  const userId = (req as any).user?.id || "anonymous";
  const userRole = (req as any).user?.roleName || "unknown";

  console.log(
    `[AI-API] ${req.method} ${req.path} - User: ${userId} (${userRole})`
  );

  // Log response time
  res.on("finish", () => {
    const duration = Date.now() - startTime;
    console.log(
      `[AI-API] ${req.method} ${req.path} - ${res.statusCode} - ${duration}ms`
    );
  });

  next();
};

/**
 * Error handling middleware for streaming responses
 */
export const handleStreamingError = (
  error: any,
  req: Request,
  res: Response,
  next: NextFunction
) => {
  console.error("Streaming error:", error);

  // If headers haven't been sent yet, send regular error response
  if (!res.headersSent) {
    return sendErrorResponse(
      res,
      "Internal server error during streaming",
      HttpStatusCodes.INTERNAL_SERVER_ERROR,
      { error: error.message }
    );
  }

  // If streaming has started, send error via SSE
  const errorChunk = {
    type: "error",
    data: error.message || "Unknown error occurred",
    sessionId: `session_${Date.now()}`,
    timestamp: new Date().toISOString(),
  };

  res.write(`data: ${JSON.stringify(errorChunk)}\n\n`);
  res.end();
};

// Extend global namespace for rate limiting
declare global {
  var rateLimitStore: Map<string, number[]>;
}
