import { Request, Response, NextFunction } from "express";
import { storageApiService } from "../../services/storageApi.service";
import { aiOpenAIQuestionService } from "../../services/aiOpenAIQuestionOld.service";
import { aiGeminiQuestionService } from "../../services/aiGeminiQuestion.service";
import { aiClaudeQuestionService } from "../../services/aiClaudeQuestion.service";
import { aiGeminiQuestionService1 } from "../../services/aiOpenAIQuestion.service";
import { questionCategorizationService } from "../../services/questionCategorization.service";

function sse(res: Response) {
  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("X-Accel-Buffering", "no");
  (res as any).flushHeaders?.();
}

export const generateQuestions = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  // Immediate log to verify endpoint is called (using console.error for immediate output)
  console.error("🎯 [CONTROLLER] /questions/generate endpoint called");
  console.error(
    "📥 [CONTROLLER] Request body:",
    JSON.stringify(req.body, null, 2)
  );
  console.error("📥 [CONTROLLER] Request headers:", {
    authorization: req.headers.authorization ? "***present***" : "missing",
    "content-type": req.headers["content-type"],
  });

  try {
    const {
      fileId,
      customPrompt,
      questionType,
      options,
      examId,
      type,
      existingQuestions,
      applyRecommendations,
    } = req.body;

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

    // Debug: Log what API received
    console.error("🔍 [API TOTAL MARKS FLOW]:", {
      step: "Controller - Received from API",
      optionsFromBody: options,
      rawTotalMarks,
      rawTotalMarksType: typeof rawTotalMarks,
      extractedTotalMarks: totalMarks,
      extractedTotalMarksType: typeof totalMarks,
      extractedTotalMarksIsValid:
        totalMarks !== undefined && !isNaN(totalMarks) && totalMarks > 0,
      extractedSubjectName: subjectName,
      extractedDifficulty: difficulty,
    });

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

    // Accept chatHistory either top-level or under context.chatHistory
    const chatHistory =
      (req.body.chatHistory as any) || (req.body.context?.chatHistory as any);

    console.error("🔍 [CONTROLLER] Extracted from body:", {
      fileId,
      customPrompt: customPrompt?.substring(0, 100),
      questionType,
      options: optionsWithFields,
      examId,
      totalMarks,
      totalMarksType: typeof totalMarks,
      subjectName,
      difficulty,
      hasChatHistory: Array.isArray(chatHistory) ? chatHistory.length : 0,
    });

    // Debug: Log what will be passed to service
    console.error("🔍 [API TOTAL MARKS FLOW]:", {
      step: "Controller - Passing to service",
      optionsWithFields,
      totalMarksInOptions: optionsWithFields.totalMarks,
      totalMarksType: typeof optionsWithFields.totalMarks,
    });

    // Pass auth token to storage API for secure downloads
    const authToken = req.headers.authorization;
    if (authToken) {
      storageApiService.setAuthToken(authToken.replace("Bearer ", ""));
      console.error("✅ [CONTROLLER] Auth token set for storage API");
    }

    console.error("📡 [CONTROLLER] Setting up SSE headers");
    process.stderr.write(
      "📡 [CONTROLLER] Setting up SSE headers (unbuffered)\n"
    );
    try {
      sse(res);
      console.error("✅ [CONTROLLER] SSE headers set successfully");
      process.stderr.write(
        "✅ [CONTROLLER] SSE headers set successfully (unbuffered)\n"
      );
    } catch (sseError: any) {
      console.error("❌ [CONTROLLER] Error setting SSE headers:", sseError);
      process.stderr.write(
        `❌ [CONTROLLER] Error setting SSE headers: ${sseError}\n`
      );
      throw sseError;
    }

    console.error("🚀 [CONTROLLER] Starting question generation...");
    process.stderr.write(
      "🚀 [CONTROLLER] Starting question generation... (unbuffered)\n"
    );
    console.error("🔍 [CONTROLLER] About to route by type:", {
      type: type || "generate",
      fileId,
      hasCustomPrompt: !!customPrompt,
      hasQuestionType: Array.isArray(questionType) && questionType.length > 0,
      hasOptions: !!options,
      hasExistingQuestions:
        Array.isArray(existingQuestions) && existingQuestions.length > 0,
    });

    let generator;
    try {
      if (typeof type === "string" && type.toLowerCase() === "analysis") {
        console.error("🔍 [CONTROLLER] Routing to analyzeExamDifficulty...");
        generator = aiOpenAIQuestionService.analyzeExamDifficulty({
          fileId,
          examId,
          type: "analysis",
          existingQuestions,
          applyRecommendations: !!applyRecommendations,
          options,
          chatHistory,
        } as any);
      } else {
        console.error("🔍 [CONTROLLER] Routing to generateSmartQuestions...");

        // Select AI provider from options or default to "claude"
        const aiProvider = (
          options?.aiProvider ||
          options?.provider ||
          "claude"
        ).toLowerCase();
        console.error("🤖 [CONTROLLER] Selected AI Provider:", aiProvider);

        // Select the appropriate service based on provider (simple: "openai", "gemini", "claude")
        let selectedService;
        if (aiProvider === "openai") {
          selectedService = aiGeminiQuestionService1; // GPT-5 service
          console.error("✅ [CONTROLLER] Using OpenAI GPT-5 service");
        } else if (aiProvider === "gemini") {
          selectedService = aiGeminiQuestionService;
          console.error("✅ [CONTROLLER] Using Google Gemini service");
        } else {
          // Default to Claude
          selectedService = aiClaudeQuestionService;
          console.error("✅ [CONTROLLER] Using Anthropic Claude service");
        }

        // Ensure totalMarks is passed both in options and as top-level for compatibility
        generator = selectedService.generateSmartQuestions({
          fileId,
          examId,
          customPrompt,
          questionType,
          options: optionsWithFields,
          chatHistory,
          totalMarks:
            totalMarks !== undefined && !isNaN(totalMarks)
              ? totalMarks
              : undefined, // Pass as top-level too
          subjectName,
          difficulty,
        } as any);
      }
      console.error("✅ [CONTROLLER] Generator created successfully");
    } catch (genError: any) {
      console.error("❌ [CONTROLLER] Error creating generator:", genError);
      console.error("❌ [CONTROLLER] Error stack:", genError?.stack);
      throw genError;
    }

    console.error("🔄 [CONTROLLER] Starting to iterate generator...");
    let chunkCount = 0;
    const allQuestions: any[] = [];
    let finalMetadata: any = null;

    for await (const chunk of generator) {
      chunkCount++;
      // console.error(
      //   `📦 [CONTROLLER] Received chunk #${chunkCount}, type: ${chunk.type}`
      // );

      // Collect individual questions
      if (chunk.type === "question" && chunk.data) {
        allQuestions.push(chunk.data);
      }

      // Capture final metadata
      if (chunk.type === "complete" && chunk.data) {
        finalMetadata = chunk.data;
      }

      res.write(`data: ${JSON.stringify(chunk)}\n\n`);
      if ((res as any).flush) (res as any).flush();
    }

    // Log final JSON with all questions
    if (allQuestions.length > 0) {
      const finalQuestionsJson = {
        totalQuestions: allQuestions.length,
        metadata: finalMetadata,
        questions: allQuestions,
      };
      console.error(
        "📋 [CONTROLLER] FINAL QUESTIONS JSON:",
        JSON.stringify(finalQuestionsJson, null, 2)
      );
    } else {
      console.error("⚠️ [CONTROLLER] No questions captured from chunks");
    }

    // console.error(
    //   `✅ [CONTROLLER] Generator completed, total chunks: ${chunkCount}`
    // );

    res.write(
      `data: ${JSON.stringify({
        type: "end",
        timestamp: new Date().toISOString(),
      })}\n\n`
    );
    res.end();
  } catch (error: any) {
    // Log actual error details
    console.error("❌ [CONTROLLER ERROR]:", {
      message: error.message,
      stack: error.stack,
      code: error.code,
      status: error.status,
      statusCode: error.statusCode,
      response: error.response?.data,
    });

    // Return generic error to client
    const genericErrorMessage =
      "An error occurred while processing your request. Please try again.";

    if (!res.headersSent) {
      res.status(500).json({ error: genericErrorMessage });
      return;
    }
    res.write(
      `data: ${JSON.stringify({
        type: "error",
        data: genericErrorMessage,
      })}\n\n`
    );
    res.end();
  }
};

export const categorizeQuestions = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  console.error("🎯 [CONTROLLER] /questions/categorize endpoint called");
  console.error(
    "📥 [CONTROLLER] Request body:",
    JSON.stringify(req.body, null, 2)
  );

  try {
    const { questions } = req.body;

    // Validate input
    if (!questions || !Array.isArray(questions) || questions.length === 0) {
      return res.status(400).json({
        error: "Questions array is required and cannot be empty",
      });
    }

    // Validate that each question has required fields
    for (let i = 0; i < questions.length; i++) {
      const q = questions[i];
      if (!q.id) {
        return res.status(400).json({
          error: `Question at index ${i} is missing 'id' field`,
        });
      }
      if (!q.question) {
        return res.status(400).json({
          error: `Question at index ${i} is missing 'question' field`,
        });
      }
      if (!q.marks || typeof q.marks !== "number" || q.marks <= 0) {
        return res.status(400).json({
          error: `Question at index ${i} has invalid 'marks' value (must be a positive number)`,
        });
      }
      if (!q.type) {
        return res.status(400).json({
          error: `Question at index ${i} is missing 'type' field`,
        });
      }
    }

    console.error("🔍 [CONTROLLER] Input validation passed:", {
      questionCount: questions.length,
      totalMarks: questions.reduce((sum: number, q: any) => sum + q.marks, 0),
    });

    // Call categorization service
    const result = await questionCategorizationService.categorizeQuestions({
      questions,
    });

    console.error("✅ [CONTROLLER] Categorization complete:", {
      topicCount: result.topics.length,
      totalMarks: result.totalMarks,
      totalQuestions: result.totalQuestions,
    });

    // Return JSON response
    return res.status(200).json(result);
  } catch (error: any) {
    // Log actual error details
    console.error("❌ [CONTROLLER] Error in categorizeQuestions:", {
      message: error.message,
      stack: error.stack,
      code: error.code,
      status: error.status,
      statusCode: error.statusCode,
      response: error.response?.data,
    });

    // Return generic error to client
    return res.status(500).json({
      error:
        "An error occurred while categorizing questions. Please try again.",
    });
  }
};
