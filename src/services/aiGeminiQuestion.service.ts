// Dynamic import for ESM package - will be initialized lazily
let genAIInstance: any = null;
async function getGenAI() {
  if (!genAIInstance) {
    const { GoogleGenAI } = await import("@google/genai");
    genAIInstance = new GoogleGenAI({
      apiKey: process.env.GEMINI_API_KEY || "",
    });
  }
  return genAIInstance;
}
import { SmartVectorStore } from "./smartVectorStore.service";
import { fileProcessingService } from "./fileProcessing.service";
import { storageApiService } from "./storageApi.service";
import { createSmartQuestionConfig } from "../config/smartQuestion.config";
import { AIQuestionRunModel } from "../models/AIQuestionRun";
import fs from "fs";
import os from "os";
import path from "path";
import {
  SmartQuestionRequest,
  GeneratedQuestion,
  QuestionMetadata,
  StreamingQuestionChunk,
  FileContent,
} from "../types/smartQuestion.types";
import { QuestionType } from "../types/question.types";
import {
  extractQuestionPlan,
  buildDynamicBasePrompt,
} from "../utils/promptBuilder";
import {
  buildAnalysisPrompt,
  parseAnalysisResponse,
} from "../utils/analysisPromptBuilder";

// genAI will be accessed via getGenAI() function

export class AIGeminiQuestionService {
  private vectorStore: SmartVectorStore;
  private config: ReturnType<typeof createSmartQuestionConfig>;

  constructor() {
    this.vectorStore = new SmartVectorStore();
    this.config = createSmartQuestionConfig();
  }

  // Helper method to list available models
  async listAvailableModels() {
    try {
      // Note: listModels() may not be available in all SDK versions
      // This is a helper method for debugging model availability
      console.log("📋 Available Gemini models (checking common models):");
      const commonModels = [
        "gemini-2.5-pro",
        "gemini-1.5-pro",
        "gemini-1.5-flash",
        "gemini-pro",
      ];
      for (const modelName of commonModels) {
        console.log(`  - ${modelName}`);
      }
    } catch (error: any) {
      console.error("❌ Error listing models:", error.message);
    }
  }

  async *generateSmartQuestions(
    request: SmartQuestionRequest
  ): AsyncGenerator<StreamingQuestionChunk, void, unknown> {
    const sessionId = `session_${Date.now()}_${Math.random()
      .toString(36)
      .substr(2, 9)}`;

    try {
      // 1) Reuse vector/file context when possible
      const reuseFilter = {
        storageFileId: request.fileId,
        vectorProvider: "gemini",
        vectorReady: true,
        geminiFileUri: { $exists: true, $ne: null },
      } as any;

      const writeFilter = request.examId
        ? { examId: request.examId }
        : { storageFileId: request.fileId };

      let existingRun = await AIQuestionRunModel.findOne(writeFilter);

      if (existingRun && existingRun.vectorProvider !== "gemini") {
        existingRun = null as any;
      }

      const hasVector = !!(
        existingRun?.vectorProvider === "gemini" &&
        existingRun?.vectorReady &&
        existingRun.geminiFileUri
      );

      console.error("🔍 [hasVector] hasVector:", hasVector);
      let fileContent: FileContent;
      if (hasVector) {
        // Fast path: reuse prepared data
        yield this.createChunk("metadata", {
          sessionId,
          message: "Reusing prepared data...",
          timestamp: new Date().toISOString(),
        });

        let fileName = existingRun?.fileMeta?.fileName;
        let mimeType = existingRun?.fileMeta?.mimeType || "application/pdf";
        let fileSize = existingRun?.fileMeta?.size || 0;

        if (!fileName || !mimeType || !fileSize) {
          try {
            const meta = await storageApiService.getFileMetadata(
              request.fileId
            );
            if (meta.code === 200) {
              fileName = meta.data.fileName || fileName;
              mimeType = meta.data.mimeType || mimeType;
              fileSize = meta.data.size || fileSize;
            }
          } catch {}
        }

        fileContent = {
          fileId: request.fileId,
          fileName: fileName || "Document",
          content: "",
          mimeType,
          fileSize,
        };
      } else {
        // Slow path: prepare vector store
        yield this.createChunk("metadata", {
          sessionId,
          message: "Preparing data...",
          timestamp: new Date().toISOString(),
        });

        let metaName = "Document";
        let metaMime = "application/pdf";
        let metaSize = 0;

        try {
          const meta = await storageApiService.getFileMetadata(request.fileId);
          if (meta.code === 200) {
            metaName = meta.data.fileName || metaName;
            metaMime = meta.data.mimeType || metaMime;
            metaSize = meta.data.size || metaSize;
          }
        } catch {}

        fileContent = {
          fileId: request.fileId,
          fileName: metaName,
          content: "",
          mimeType: metaMime,
          fileSize: metaSize,
        } as FileContent;

        try {
          await this.ensureEmbeddingsMongo(
            request.fileId,
            fileContent,
            request.examId
          );
        } catch (embedError: any) {
          // Log actual error details
          console.error("❌ [EMBED ERROR]:", {
            message: embedError.message,
            stack: embedError.stack,
            code: embedError.code,
            status: embedError.status,
            statusCode: embedError.statusCode,
            response: embedError.response?.data,
          });

          // Return generic error to client
          yield this.createChunk(
            "error",
            "An error occurred while preparing the document. Please try again.",
            sessionId
          );
          return;
        }
      }

      // 3) Generate questions
      yield this.createChunk("metadata", {
        sessionId,
        message: "Generating questions...",
        timestamp: new Date().toISOString(),
      });

      const startTime = Date.now();

      // Extract requested total marks
      const requestedPlan = request.customPrompt
        ? extractQuestionPlan(request.customPrompt)
        : { totalMarks: 50, totalQuestions: 0, types: {} };

      const rawTotalMarks = request.options?.totalMarks ?? request.totalMarks;
      const apiTotalMarks =
        rawTotalMarks !== undefined && rawTotalMarks !== null
          ? typeof rawTotalMarks === "string"
            ? parseInt(rawTotalMarks, 10)
            : Number(rawTotalMarks)
          : null;

      const requestedTotalMarks =
        apiTotalMarks !== null && !isNaN(apiTotalMarks as number)
          ? apiTotalMarks
          : requestedPlan.totalMarks && requestedPlan.totalMarks > 0
          ? requestedPlan.totalMarks
          : 50;

      const requestedTotalQuestions = requestedPlan.totalQuestions || 0;

      // Model selection: Use Gemini Pro for better reasoning and relevance
      const questionCountThreshold =
        this.config.modelSelection?.questionCountThreshold || 40;
      const shouldUseProModel =
        requestedTotalQuestions >= questionCountThreshold;
      // Use Gemini 2.5 Pro for better reasoning, relevance, and quality
      // 2.5 Pro model has improved understanding and generates more relevant questions
      let selectedModel = shouldUseProModel
        ? "gemini-2.5-pro"
        : "gemini-2.5-pro"; // Always use 2.5 Pro for better relevance

      console.error("🤖 [MODEL SELECTION]:", {
        requestedTotalQuestions,
        threshold: questionCountThreshold,
        selectedModel,
      });

      // Check conversation history
      let previousTotal = 0;
      let hasConversationHistory = false;
      const filter = request.examId
        ? { examId: request.examId }
        : { storageFileId: request.fileId };

      try {
        let run = await AIQuestionRunModel.findOne(filter);
        if (
          run?.conversationHistory &&
          run?.lastGeneratedQuestions &&
          Array.isArray(run.lastGeneratedQuestions)
        ) {
          previousTotal = run.lastGeneratedQuestions.length;
          hasConversationHistory = true;
        }
      } catch (error: any) {
        // Silent fail
      }

      const primaryType: QuestionType =
        Array.isArray(request.questionType) && request.questionType.length > 0
          ? (request.questionType[0] as QuestionType)
          : ("mcq" as QuestionType);

      // Generate questions
      let questionsResult = await this.generateWithGemini(
        "",
        primaryType,
        request.customPrompt,
        {
          ...(request.options || {}),
          fileId: request.fileId,
          fileName: fileContent.fileName,
          examId: request.examId,
          previousTotal,
          hasConversationHistory,
          model: selectedModel,
          questionCount: requestedTotalQuestions,
          totalMarks: requestedTotalMarks,
        }
      );

      let questions = questionsResult.questions;
      let conversationHistory = questionsResult.conversationHistory;

      // Retry logic
      if (
        requestedTotalQuestions > 0 &&
        questions.length < requestedTotalQuestions
      ) {
        const missingCount = requestedTotalQuestions - questions.length;
        console.error(
          `⚠️ [RETRY] Generated ${questions.length} questions, target was ${requestedTotalQuestions}. Missing ${missingCount}. Retrying...`
        );

        const enhancedPrompt = `${
          request.customPrompt || ""
        }\n\n⚠️ CRITICAL: You generated ${
          questions.length
        } questions but need EXACTLY ${requestedTotalQuestions} questions. Generate the missing ${missingCount} question(s) now.`;

        questionsResult = await this.generateWithGemini(
          "",
          primaryType,
          enhancedPrompt,
          {
            ...(request.options || {}),
            fileId: request.fileId,
            fileName: fileContent.fileName,
            examId: request.examId,
            previousTotal,
            hasConversationHistory,
            model: "gemini-2.5-pro",
            questionCount: requestedTotalQuestions,
            totalMarks: requestedTotalMarks,
            conversationHistory,
          }
        );

        questions = questionsResult.questions;
        conversationHistory = questionsResult.conversationHistory;

        // Fallback: retry with stronger prompt
        if (questions.length < requestedTotalQuestions) {
          console.error(
            `⚠️ [FALLBACK] Still missing questions after retry. Trying with stronger prompt...`
          );

          questionsResult = await this.generateWithGemini(
            "",
            primaryType,
            `CRITICAL: Generate EXACTLY ${requestedTotalQuestions} questions. ${request.customPrompt}`,
            {
              ...(request.options || {}),
              fileId: request.fileId,
              fileName: fileContent.fileName,
              examId: request.examId,
              previousTotal,
              hasConversationHistory,
              model: "gemini-2.5-pro", //"gemini-2.5-pro",
              questionCount: requestedTotalQuestions,
              totalMarks: requestedTotalMarks,
              conversationHistory,
            }
          );

          questions = questionsResult.questions;
          conversationHistory = questionsResult.conversationHistory;
        }
      }

      if (!questions || questions.length === 0) {
        console.error("❌ [ERROR] No questions generated");
        yield this.createChunk(
          "error",
          "No questions were generated. Please try again.",
          sessionId
        );
        return;
      }

      // Adjust marks
      const adjustedQuestions = this.adjustMarksToMatchTotal(
        questions,
        requestedTotalMarks
      );

      yield this.createChunk(
        "metadata",
        {
          action: hasConversationHistory ? "modified" : "generated",
          clear: !hasConversationHistory,
        },
        sessionId
      );

      // Ensure subjective answers exist
      const ensuredQuestions = adjustedQuestions.map((q) => {
        if (
          (q.type === "shortAnswer" || q.type === "longAnswer") &&
          (!q.answer || String(q.answer).trim() === "")
        ) {
          const fallback =
            q.explanation && String(q.explanation).trim().length > 0
              ? String(q.explanation)
              : "Sample answer not provided by the model.";
          return { ...q, answer: fallback };
        }
        return q;
      });

      // Stream questions
      for (const q of ensuredQuestions) {
        yield this.createChunk("question", q, sessionId);
      }

      // Save conversation history
      try {
        const initialHistory = (request.chatHistory || []).map((m) => ({
          role: m.role,
          content: m.content,
          timestamp: m.timestamp || Date.now(),
        }));

        const fullHistory = [...initialHistory, ...conversationHistory];

        const questionsToStore = ensuredQuestions.map((q) => ({
          questionType: q.type,
          questionText: q.question,
          options: q.options,
          answer: q.answer,
          marks: q.marks,
          difficulty: q.difficulty,
          explanation: q.explanation,
        }));

        await AIQuestionRunModel.updateOne(
          filter,
          {
            $set: {
              storageFileId: request.fileId,
              ...(request.examId ? { examId: request.examId } : {}),
              lastGeneratedQuestions: questionsToStore,
            },
            $push: {
              conversationHistory: { $each: fullHistory },
            },
          },
          { upsert: true }
        );
      } catch (saveError: any) {
        console.error(
          "❌ [ERROR] Failed to save conversation:",
          saveError.message
        );
      }

      // Yield completion
      let questionsAddedMeta: number | undefined = undefined;
      if (hasConversationHistory && previousTotal > 0) {
        questionsAddedMeta = Math.max(
          0,
          adjustedQuestions.length - previousTotal
        );
      }

      const metadata: QuestionMetadata = {
        totalQuestions: adjustedQuestions.length,
        questionTypes: this.countByType(adjustedQuestions),
        difficulty: this.countByDifficulty(adjustedQuestions),
        processingTime: Date.now() - startTime,
        fileInfo: {
          fileName: fileContent.fileName,
          fileSize: fileContent.fileSize,
          mimeType: fileContent.mimeType,
        },
        action: hasConversationHistory ? "modified" : "generated",
        questionsAdded: questionsAddedMeta,
        previousTotal: hasConversationHistory ? previousTotal : undefined,
      };

      yield this.createChunk("complete", metadata, sessionId);
    } catch (error: any) {
      // Log actual error details
      console.error("❌ [GEMINI GENERATE ERROR]:", {
        message: error.message,
        stack: error.stack,
        code: error.code,
        status: error.status,
        statusCode: error.statusCode,
        response: error.response?.data,
      });

      // Return generic error to client
      yield this.createChunk(
        "error",
        "An error occurred while generating questions. Please try again.",
        sessionId
      );
    }
  }

  private async ensureEmbeddingsMongo(
    fileId: string,
    fileContent: FileContent,
    examId?: string,
    forceReupload: boolean = false
  ): Promise<void> {
    console.error("🔄 [ENSURE EMBEDDINGS] Starting:", {
      fileId,
      fileName: fileContent.fileName,
      examId: examId || "none",
      forceReupload,
    });

    const writeFilter = examId ? { examId } : { storageFileId: fileId };
    const reuseFilter = {
      storageFileId: fileId,
      vectorProvider: "gemini",
      vectorReady: true,
      geminiFileUri: { $exists: true, $ne: null },
    } as any;

    let existing = await AIQuestionRunModel.findOne(writeFilter);

    if (!existing && examId) {
      existing = await AIQuestionRunModel.findOne(reuseFilter);
    }

    // Skip reuse if forceReupload is true (e.g., after a 403 error from stale URI)
    if (
      !forceReupload &&
      existing?.vectorProvider === "gemini" &&
      existing.vectorReady &&
      existing.geminiFileUri
    ) {
      console.error("✅ [ENSURE EMBEDDINGS] Reusing existing vector");

      if (examId && existing.examId !== examId) {
        await AIQuestionRunModel.updateOne(
          writeFilter,
          {
            $set: {
              storageFileId: fileId,
              examId,
              vectorProvider: "gemini",
              geminiFileUri: existing.geminiFileUri,
              geminiFileName: existing.geminiFileName,
              vectorReady: true,
              fileMeta: {
                fileName: fileContent.fileName,
                mimeType: fileContent.mimeType,
                size: fileContent.fileSize,
              },
            },
          },
          { upsert: true }
        );
      }
      return;
    }

    if (forceReupload) {
      console.error(
        "🔄 [ENSURE EMBEDDINGS] Force re-upload requested (stale URI detected), skipping cache"
      );
    }

    // Upload file to Gemini
    console.error("📥 [ENSURE EMBEDDINGS] Downloading file...");
    const fileBuffer = await storageApiService.downloadFileContent(fileId);

    const tempPath = path.join(
      os.tmpdir(),
      `upload_${Date.now()}_${Math.random().toString(36).substring(7)}_${
        fileContent.fileName
      }`
    );

    fs.writeFileSync(tempPath, fileBuffer);

    try {
      console.error("📤 [ENSURE EMBEDDINGS] Uploading to Gemini...");

      // New SDK: Use genAI.files.upload() instead of fileManager
      const genAI = await getGenAI();
      const uploadResult = await genAI.files.upload({
        file: tempPath, // File path as string
        config: {
          mimeType: fileContent.mimeType,
          displayName: fileContent.fileName,
        },
      });

      console.error(
        "✅ [ENSURE EMBEDDINGS] Upload complete:",
        uploadResult.uri || uploadResult.name
      );

      // Wait for file processing
      const fileName = uploadResult.name;
      if (!fileName) {
        throw new Error("File upload failed: no file name returned");
      }
      let file = await genAI.files.get({ name: fileName });
      while (file.state === "PROCESSING") {
        await new Promise((resolve) => setTimeout(resolve, 2000));
        file = await genAI.files.get({ name: fileName });
      }

      if (file.state === "FAILED") {
        throw new Error("Gemini file processing failed");
      }

      console.error(
        "✅ [ENSURE EMBEDDINGS] File ready:",
        file.uri || file.name
      );

      // Save to MongoDB
      await AIQuestionRunModel.updateOne(
        writeFilter,
        {
          $set: {
            storageFileId: fileId,
            ...(examId ? { examId } : {}),
            vectorProvider: "gemini",
            geminiFileUri: file.uri,
            geminiFileName: file.name,
            vectorReady: true,
            fileMeta: {
              fileName: fileContent.fileName,
              mimeType: fileContent.mimeType,
              size: fileContent.fileSize,
            },
          },
        },
        { upsert: true }
      );

      console.error("✅ [ENSURE EMBEDDINGS] Complete!");
    } finally {
      try {
        if (fs.existsSync(tempPath)) {
          fs.unlinkSync(tempPath);
        }
      } catch {}
    }
  }

  private async generateWithGemini(
    context: string,
    questionType: QuestionType,
    customPrompt?: string,
    options?: any
  ): Promise<{ questions: GeneratedQuestion[]; conversationHistory: any[] }> {
    // Default to Gemini 2.5 Pro for better reasoning and relevance
    const modelToUse = (options as any)?.model || "gemini-2.5-pro"; //"gemini-2.5-pro";

    console.error("🤖 [GENERATE MODEL]:", {
      selectedModel: modelToUse,
      questionCount: (options as any)?.questionCount || 0,
    });

    // Get file URI
    let geminiFileUri: string | undefined;
    let geminiFileMimeType: string | undefined;
    const examId = (options as any)?.examId;
    const filter = examId
      ? { examId }
      : { storageFileId: (options || {}).fileId };

    let run = await AIQuestionRunModel.findOne(filter);

    if (run?.geminiFileUri && run.vectorReady) {
      geminiFileUri = run.geminiFileUri;
      geminiFileMimeType = run.fileMeta?.mimeType;
    } else {
      const reuseCandidate = await AIQuestionRunModel.findOne({
        storageFileId: (options || {}).fileId,
        vectorProvider: "gemini",
        vectorReady: true,
        geminiFileUri: { $exists: true, $ne: null },
      });

      if (reuseCandidate) {
        geminiFileUri = reuseCandidate.geminiFileUri as any;
        geminiFileMimeType = reuseCandidate.fileMeta?.mimeType;
      }
    }
    console.error("🔍 [geminiFileUri] geminiFileUri:", geminiFileUri);

    if (!geminiFileUri) {
      throw new Error("Gemini file not ready");
    }

    const fileName = (options || {}).fileName || "Document";
    const subjectName = (options as any)?.subjectName;
    const difficulty = (options as any)?.difficulty;
    const totalMarks = (options as any)?.totalMarks;

    // Get previous questions count for operation validation
    // Use passed previousTotal if available (from outer function), otherwise use lastQuestionsCount
    const previousQuestionsCount = (options as any)?.previousTotal || 0;
    const hasConvHistory = (options as any)?.hasConversationHistory || false;

    // Use the custom prompt as-is - let Gemini interpret natural language
    // We'll ensure previous questions are in conversation history so Gemini has context
    let promptToUse = customPrompt || "Generate questions now.";

    // Add context when previous questions exist
    // Make it explicit: if user says "add", return ALL existing + new; if "modify", return ALL existing modified
    if (previousQuestionsCount > 0) {
      const promptLower = (promptToUse || "").toLowerCase();
      const isAdding =
        promptLower.includes("add") ||
        promptLower.includes("more") ||
        promptLower.includes("additional") ||
        promptLower.includes("extra");

      if (isAdding) {
        promptToUse = `${promptToUse}

Important: You have ${previousQuestionsCount} existing questions in the conversation history above. When the user asks to add questions, you must return ALL ${previousQuestionsCount} existing questions PLUS the new questions requested. Your response should contain MORE than ${previousQuestionsCount} questions total.`;
      }
      //       else {
      //         promptToUse = `${promptToUse}

      // Important: You have ${previousQuestionsCount} existing questions in the conversation history above. When modifying questions, return ALL ${previousQuestionsCount} existing questions with the requested changes applied. Your response should contain EXACTLY ${previousQuestionsCount} questions.`;
      //       }
    }

    let instructions = buildDynamicBasePrompt(
      `Document: ${fileName}. Use the provided document to generate accurate questions based on its content.`,
      promptToUse,
      // true,
      // false,
      subjectName,
      difficulty,
      totalMarks
    );

    // // Add final reminder when adding questions to override any "EXACTLY X" requirements
    // if (previousQuestionsCount > 0) {
    //   const promptLower = (customPrompt || "").toLowerCase();
    //   const isAdding =
    //     promptLower.includes("add") ||
    //     promptLower.includes("more") ||
    //     promptLower.includes("additional") ||
    //     promptLower.includes("extra");

    //   if (isAdding) {
    //     instructions += `\n\nRemember: Your response must include ALL ${previousQuestionsCount} existing questions from the conversation history PLUS the new questions requested. Total questions should be MORE than ${previousQuestionsCount}.`;
    //   }
    // }

    try {
      // New SDK: Use models.generateContent() directly instead of getModel()
      // We'll use genAI.models.generateContent() for generation

      // Get conversation history
      let previousHistory = (options as any)?.conversationHistory || [];

      // If we have previous questions, ensure they're in conversation history
      // This allows Gemini to naturally interpret instructions like "add 2 more questions"
      if (previousQuestionsCount > 0) {
        // Get previous questions from database if not in conversation history
        try {
          const run = await AIQuestionRunModel.findOne(filter);
          if (
            run?.lastGeneratedQuestions &&
            Array.isArray(run.lastGeneratedQuestions)
          ) {
            const previousQuestionsJson = JSON.stringify({
              questions: run.lastGeneratedQuestions.map(
                (q: any, idx: number) => ({
                  questionNumber: idx + 1,
                  questionType: q.questionType,
                  questionText: q.questionText,
                  options: q.options,
                  correctAnswer: q.answer,
                  marks: q.marks,
                  difficulty: q.difficulty,
                  explanation: q.explanation,
                })
              ),
            });

            // Check if previous questions are already in history
            // More accurate check: look for JSON structure with questions array
            const hasPreviousQuestionsInHistory = previousHistory.some(
              (msg: any) => {
                if (msg.role === "assistant" && msg.content) {
                  try {
                    // Try to parse as JSON to check if it contains questions
                    const parsed = JSON.parse(msg.content);
                    return (
                      parsed.questions &&
                      Array.isArray(parsed.questions) &&
                      parsed.questions.length > 0
                    );
                  } catch {
                    // If not JSON, check for question indicators
                    return (
                      msg.content.includes('"questions"') ||
                      msg.content.includes("questionNumber") ||
                      msg.content.includes("questionText")
                    );
                  }
                }
                return false;
              }
            );

            // If not in history, add them
            // NOTE: This is necessary because generateContent() is stateless
            // Gemini doesn't maintain history between API calls, so we must
            // explicitly include previous questions in the contents array
            if (!hasPreviousQuestionsInHistory) {
              previousHistory = [
                {
                  role: "user",
                  content: "Here are the current questions:",
                  timestamp: Date.now(),
                },
                {
                  role: "assistant",
                  content: previousQuestionsJson,
                  timestamp: Date.now(),
                },
                ...previousHistory,
              ];
              console.error(
                "🔍 [HISTORY] Added previous questions to conversation history:",
                {
                  questionCount: run.lastGeneratedQuestions.length,
                  reason:
                    "generateContent() is stateless - history must be explicitly provided",
                }
              );
            } else {
              console.error(
                "✅ [HISTORY] Previous questions already in conversation history, skipping duplicate"
              );
            }
          }
        } catch (error: any) {
          console.error(
            "⚠️ [WARNING] Failed to load previous questions for history:",
            error.message
          );
        }
      }

      // Use Google AI File Search (grounding) approach
      // According to docs: https://ai.google.dev/gemini-api/docs/file-search
      // We pass the file in the contents array with the text prompt

      const contents: any[] = [];

      // Add conversation history first (if exists)
      if (previousHistory.length > 0) {
        console.error(
          "🔍 [CONTENTS] Adding conversation history to contents:",
          {
            historyLength: previousHistory.length,
            historyPreview: previousHistory.map((msg: any) => ({
              role: msg.role,
              contentLength: msg.content?.length || 0,
              hasQuestions: msg.content?.includes('"questions"') || false,
            })),
          }
        );

        previousHistory.forEach((msg: any) => {
          contents.push({
            role: msg.role === "assistant" ? "model" : "user",
            parts: [{ text: msg.content }],
          });
        });
      } else {
        console.error(
          "⚠️ [CONTENTS] No conversation history found, previousQuestionsCount:",
          previousQuestionsCount
        );
      }

      // Add current message with file reference and instructions
      const currentParts: any[] = [];

      // Add file reference (for grounding/file search)
      if (geminiFileUri) {
        currentParts.push({
          fileData: {
            mimeType: geminiFileMimeType || "application/pdf",
            fileUri: geminiFileUri,
          },
        });
      }

      // Add text instruction
      currentParts.push({ text: instructions });

      contents.push({
        role: "user",
        parts: currentParts,
      });

      // Generate content with file grounding with retry logic for 503 errors
      // Lower temperature (0.1) for more focused, relevant responses
      // Higher maxOutputTokens for complete responses

      let lastError: any;
      let result: any;

      // Try to generate with automatic retry for 403 file access errors
      // This handles cases where files from library have stale/invalid URIs
      try {
        // New SDK: Use genAI.models.generateContent() directly
        const genAI = await getGenAI();
        result = await genAI.models.generateContent({
          model: modelToUse,
          contents,
          config: {
            temperature: 0.1, // Lower temperature for more relevant, focused responses
            maxOutputTokens: 16384, // Increased for better reasoning and complete responses
            responseMimeType: "application/json", // Request JSON response
            // topP: 0.4, // Nucleus sampling for better relevance
            // topK: 20, // Limit vocabulary for more focused responses
          },
        });
        if (!result) {
          throw (
            lastError || new Error("Failed to generate content after retries")
          );
        }
      } catch (fileAccessError: any) {
        // Check if it's a 403 file access error (stale file URI from library)
        const isFileAccessError =
          fileAccessError.message?.includes("403 Forbidden") ||
          fileAccessError.message?.includes("403") ||
          (fileAccessError.status === 403 &&
            fileAccessError.message?.includes("File")) ||
          fileAccessError.message?.includes(
            "You do not have permission to access the File"
          ) ||
          fileAccessError.message?.includes("may not exist");

        if (isFileAccessError && geminiFileUri && (options || {}).fileId) {
          console.error(
            "⚠️ [GEMINI FILE ERROR] File access denied (403) - likely stale URI from library, re-uploading...",
            {
              fileUri: geminiFileUri,
              fileId: (options || {}).fileId,
              error: fileAccessError.message,
            }
          );

          try {
            // Get file metadata and content for re-upload
            const fileId = (options || {}).fileId;
            const fileMetadata = await storageApiService.getFileMetadata(
              fileId
            );
            if (fileMetadata.code !== 200 || !fileMetadata.data) {
              throw new Error("Failed to fetch file metadata for re-upload");
            }

            const { fileName, mimeType } = fileMetadata.data;
            const fileBuffer = await storageApiService.downloadFileContent(
              fileId
            );

            // Create FileContent object
            const fileContent: FileContent = {
              fileId,
              fileName,
              mimeType,
              fileSize: fileBuffer.length,
              content: "", // Not needed for Gemini upload
            };

            // Re-upload file to Gemini (this will update the URI in database)
            console.error(
              "🔄 [GEMINI FILE ERROR] Re-uploading file to Gemini..."
            );
            await this.ensureEmbeddingsMongo(
              fileId,
              fileContent,
              (options as any)?.examId,
              true // Force re-upload even if URI exists
            );

            // Get the new file URI
            const updatedRun = await AIQuestionRunModel.findOne(
              (options as any)?.examId
                ? { examId: (options as any).examId }
                : { storageFileId: fileId }
            );

            if (!updatedRun?.geminiFileUri) {
              throw new Error("Failed to get new file URI after re-upload");
            }

            // Update the file URI in contents
            const newFileUri = updatedRun.geminiFileUri;
            const newMimeType =
              updatedRun.fileMeta?.mimeType || geminiFileMimeType;

            console.error(
              "✅ [GEMINI FILE ERROR] File re-uploaded, retrying generation...",
              {
                oldUri: geminiFileUri,
                newFileUri,
                newMimeType,
              }
            );

            // Update the contents with new file URI
            const updatedContents = contents.map((content: any) => {
              if (content.role === "user" && content.parts) {
                return {
                  ...content,
                  parts: content.parts.map((part: any) => {
                    if (part.fileData) {
                      return {
                        fileData: {
                          mimeType: newMimeType || "application/pdf",
                          fileUri: newFileUri,
                        },
                      };
                    }
                    return part;
                  }),
                };
              }
              return content;
            });

            // Retry generation with new file URI
            const genAI = await getGenAI();
            result = await genAI.models.generateContent({
              model: modelToUse,
              contents: updatedContents,
              config: {
                temperature: 0.1,
                maxOutputTokens: 16384,
                responseMimeType: "application/json",
                topP: 0.8,
                topK: 40,
              },
            });

            if (!result) {
              throw new Error(
                "Failed to generate content after file re-upload"
              );
            }

            console.error(
              "✅ [GEMINI FILE ERROR] Successfully generated after file re-upload"
            );
          } catch (reuploadError: any) {
            console.error("❌ [GEMINI FILE ERROR] Failed to re-upload file:", {
              error: reuploadError.message,
              stack: reuploadError.stack,
            });
            // Throw the original file access error
            throw fileAccessError;
          }
        } else {
          // Not a file access error or can't retry, throw original error
          throw fileAccessError;
        }
      }

      // New SDK: Response structure - result.text is directly available
      const content = result.text || result.response?.text() || "";

      // Debug: Log raw response from Gemini
      console.error("🔍 [GEMINI RAW RESPONSE]:", {
        contentLength: content.length,
        contentPreview: content.substring(0, 500),
        contentEnd: content.substring(Math.max(0, content.length - 200)),
        hasJsonStart: content.includes("{"),
        hasJsonEnd: content.includes("}"),
        hasQuestionsKey: content.includes('"questions"'),
        firstBracePos: content.indexOf("{"),
        lastBracePos: content.lastIndexOf("}"),
      });

      // Parse response with robust JSON cleaning
      let cleaned = content.trim();

      // Remove markdown code blocks
      if (cleaned.startsWith("```json")) {
        cleaned = cleaned.replace(/^```json\s*/, "").replace(/```\s*$/, "");
      } else if (cleaned.startsWith("```")) {
        cleaned = cleaned.replace(/^```\s*/, "").replace(/```\s*$/, "");
      }

      // Extract JSON object/array - handle both object and array formats
      // Gemini might return: {"questions": [...]} OR [{...}, {...}]
      const arrayStart = cleaned.indexOf("[");
      const objectStart = cleaned.indexOf("{");

      let jsonStart: number;
      let jsonEnd: number = -1;

      // Check if response starts with array (Gemini sometimes returns [{...}, {...}])
      if (
        arrayStart !== -1 &&
        (objectStart === -1 || arrayStart < objectStart)
      ) {
        // Array format: [{...}, {...}]
        jsonStart = arrayStart;
        let bracketCount = 0;
        for (let i = arrayStart; i < cleaned.length; i++) {
          if (cleaned[i] === "[") bracketCount++;
          if (cleaned[i] === "]") bracketCount--;
          if (bracketCount === 0) {
            jsonEnd = i;
            break;
          }
        }
        if (bracketCount !== 0 || jsonEnd === -1) {
          jsonEnd = cleaned.lastIndexOf("]");
          if (jsonEnd === -1 || jsonEnd <= jsonStart) {
            throw new Error("Incomplete JSON array in response");
          }
        }
      } else {
        // Object format: {"questions": [...]}
        jsonStart = objectStart;
        if (jsonStart === -1) {
          throw new Error("No JSON object or array found in response");
        }

        // Find matching closing brace by counting braces
        let braceCount = 0;
        jsonEnd = jsonStart;
        for (let i = jsonStart; i < cleaned.length; i++) {
          if (cleaned[i] === "{") braceCount++;
          if (cleaned[i] === "}") braceCount--;
          if (braceCount === 0) {
            jsonEnd = i;
            break;
          }
        }

        if (jsonEnd <= jsonStart) {
          // Fallback to lastIndexOf if brace counting fails
          jsonEnd = cleaned.lastIndexOf("}");
          if (jsonEnd === -1 || jsonEnd <= jsonStart) {
            throw new Error("Incomplete JSON object in response");
          }
        }
      }

      // Extract only the JSON part
      cleaned = cleaned.substring(jsonStart, jsonEnd + 1);

      // Debug: Log extracted JSON
      const isArrayFormat = cleaned.trim().startsWith("[");
      console.error("🔍 [GEMINI EXTRACTED JSON]:", {
        format: isArrayFormat ? "array" : "object",
        extractedLength: cleaned.length,
        extractedPreview: cleaned.substring(0, 300),
        extractedEnd: cleaned.substring(Math.max(0, cleaned.length - 200)),
        jsonStart,
        jsonEnd,
        hasQuestionsKey: cleaned.includes('"questions"'),
        startsWithBracket: cleaned.trim().startsWith("["),
        startsWithBrace: cleaned.trim().startsWith("{"),
      });

      // Try to fix common JSON issues and parse
      let parsed: any;
      try {
        // Remove trailing commas in arrays and objects
        cleaned = cleaned.replace(/,(\s*[}\]])/g, "$1");
        // Fix double commas
        cleaned = cleaned.replace(/,\s*,/g, ",");
        // Trim any trailing whitespace (but keep the JSON structure)
        cleaned = cleaned.trim();

        parsed = JSON.parse(cleaned);
      } catch (parseError: any) {
        const errorPosition = parseError.message.match(/position (\d+)/)?.[1];
        const isAfterJsonError = parseError.message.includes("after JSON");

        console.error("❌ [JSON PARSE ERROR]:", {
          error: parseError.message,
          position: errorPosition,
          isAfterJsonError,
          cleanedLength: cleaned.length,
          cleanedPreview: cleaned.substring(0, 500),
          cleanedAroundError: errorPosition
            ? cleaned.substring(
                Math.max(0, parseInt(errorPosition) - 200),
                Math.min(cleaned.length, parseInt(errorPosition) + 200)
              )
            : "N/A",
        });

        // If error is "after JSON", try to extract valid JSON before the error position
        if (isAfterJsonError && errorPosition) {
          try {
            const errorPos = parseInt(errorPosition);
            // Extract JSON up to the error position
            let truncatedJson = cleaned.substring(0, errorPos).trim();
            // Find the last complete closing brace
            const lastBrace = truncatedJson.lastIndexOf("}");
            if (lastBrace !== -1) {
              truncatedJson = truncatedJson.substring(0, lastBrace + 1);
              // Clean up trailing commas
              truncatedJson = truncatedJson.replace(/,(\s*[}\]])/g, "$1");
              truncatedJson = truncatedJson.replace(/,\s*,/g, ",");

              parsed = JSON.parse(truncatedJson);
              console.error(
                "✅ [JSON RECOVERY] Successfully parsed JSON truncated at error position"
              );
            }
          } catch (recoveryError: any) {
            console.error("❌ [JSON RECOVERY FAILED]:", recoveryError.message);
          }
        }

        // If we still don't have parsed data, try to extract and parse just the questions array
        if (!parsed) {
          const questionsKeyIndex = cleaned.indexOf('"questions"');
          if (questionsKeyIndex !== -1) {
            // Find the opening bracket after "questions"
            const arrayStart = cleaned.indexOf("[", questionsKeyIndex);
            if (arrayStart !== -1) {
              // Find matching closing bracket by counting brackets
              let bracketCount = 0;
              let arrayEnd = arrayStart;
              for (let i = arrayStart; i < cleaned.length; i++) {
                if (cleaned[i] === "[") bracketCount++;
                if (cleaned[i] === "]") bracketCount--;
                if (bracketCount === 0) {
                  arrayEnd = i;
                  break;
                }
              }

              if (arrayEnd > arrayStart) {
                try {
                  // Extract the array content
                  let questionsJson = cleaned.substring(
                    arrayStart,
                    arrayEnd + 1
                  );
                  // Remove trailing commas
                  questionsJson = questionsJson.replace(/,(\s*[}\]])/g, "$1");
                  // Remove double commas
                  questionsJson = questionsJson.replace(/,\s*,/g, ",");

                  const questionsArray = JSON.parse(questionsJson);
                  parsed = { questions: questionsArray };
                  console.error(
                    "✅ [FALLBACK PARSE] Successfully extracted questions array:",
                    questionsArray.length
                  );
                } catch (fallbackError: any) {
                  console.error(
                    "❌ [FALLBACK PARSE ERROR]:",
                    fallbackError.message
                  );
                  throw new Error(
                    `Failed to parse JSON response: ${parseError.message}. Raw content length: ${content.length}`
                  );
                }
              } else {
                throw new Error(
                  `Failed to parse JSON response: ${parseError.message}. Could not find matching bracket.`
                );
              }
            } else {
              throw new Error(
                `Failed to parse JSON response: ${parseError.message}. Raw content length: ${content.length}`
              );
            }
          } else {
            throw new Error(
              `Failed to parse JSON response: ${parseError.message}. Raw content length: ${content.length}`
            );
          }
        }
      }
      // Handle different response formats:
      // 1. {"questions": [...]} - parsed.questions is array
      // 2. [{...}, {...}] - parsed itself is array
      // 3. {...} - single question object
      let arr: any[] = [];

      if (Array.isArray(parsed)) {
        // Response is array format: [{...}, {...}]
        arr = parsed;
      } else if (Array.isArray(parsed?.questions)) {
        // Response is object with questions array: {"questions": [...]}
        arr = parsed.questions;
      } else if (parsed?.questionType && parsed?.questionText) {
        // Single question object
        arr = [parsed];
      } else if (parsed?.questionNumber) {
        // Single question with questionNumber
        arr = [parsed];
      }

      // Debug: Log question count after parsing
      console.error("🔍 [GEMINI PARSED QUESTIONS]:", {
        parsedQuestionsCount: arr.length,
        requestedCount: (options as any)?.questionCount || "N/A",
        customPrompt: customPrompt?.substring(0, 100) || "N/A",
        firstQuestionPreview: arr[0]
          ? {
              questionNumber: arr[0].questionNumber,
              questionType: arr[0].questionType,
              questionTextPreview: (
                arr[0].questionText ||
                arr[0].question ||
                ""
              ).substring(0, 100),
            }
          : "No questions",
      });

      const mapped: GeneratedQuestion[] = arr.map((q: any, idx: number) => {
        const typeMap: Record<string, string> = {
          true_false: "trueFalse",
          "true false": "trueFalse",
          truefalse: "trueFalse",
          tf: "trueFalse",
          short_answer: "shortAnswer",
          "short answer": "shortAnswer",
          shortanswer: "shortAnswer",
          long_answer: "longAnswer",
          "long answer": "longAnswer",
          longanswer: "longAnswer",
          fill_in_the_blank: "fillInTheBlank",
          "fill in the blank": "fillInTheBlank",
          "fill in blank": "fillInTheBlank",
          fill_in_blank: "fillInTheBlank",
          fillintheblank: "fillInTheBlank",
          fillblank: "fillInTheBlank",
          blank: "fillInTheBlank",
          mcq: "mcq",
          mcqs: "mcqs",
          "multiple choice": "mcq",
          multiple_choice: "mcq",
          multiplechoice: "mcq",
          poll: "poll",
          subjective: "subjective",
          open: "open",
          matching: "matching",
          brainstorming: "brainstorming",
        };
        // Normalize the type string: remove spaces, convert to lowercase, handle variations
        let t = (q.questionType || questionType || "mcq")
          .toString()
          .toLowerCase()
          .trim();

        // Try various normalization strategies
        let mappedType: QuestionType | undefined = undefined;

        // Strategy 1: Direct match
        if (typeMap[t]) {
          mappedType = typeMap[t] as QuestionType;
        }

        // Strategy 2: Match with spaces replaced by underscores
        if (!mappedType && typeMap[t.replace(/\s+/g, "_")]) {
          mappedType = typeMap[t.replace(/\s+/g, "_")] as QuestionType;
        }

        // Strategy 3: Match with underscores/hyphens removed
        if (!mappedType) {
          const normalized = t.replace(/[_\s-]/g, "");
          if (typeMap[normalized]) {
            mappedType = typeMap[normalized] as QuestionType;
          }
        }

        // Strategy 4: Match with underscores replaced by spaces
        if (!mappedType && typeMap[t.replace(/_/g, " ")]) {
          mappedType = typeMap[t.replace(/_/g, " ")] as QuestionType;
        }

        // Fallback to original or default
        mappedType = mappedType || (t as QuestionType);

        // Enforce canonical enum set only
        const allowedTypes: QuestionType[] = [
          "mcq",
          "mcqs",
          "trueFalse",
          "shortAnswer",
          "longAnswer",
          "fillInTheBlank",
          "poll",
          "subjective",
          "open",
          "matching",
          "brainstorming",
        ] as unknown as QuestionType[];
        if (!allowedTypes.includes(mappedType)) {
          mappedType = "mcq" as QuestionType;
        }

        // Debug log if type was mapped (to help troubleshoot type issues)
        const originalType = q.questionType || questionType || "mcq";
        if (String(mappedType) !== String(originalType).toLowerCase()) {
          console.error("🔄 [TYPE MAPPING] Mapped question type:", {
            original: originalType,
            normalized: t,
            mapped: mappedType,
          });
        }

        // Extract answer with multiple fallbacks and different field names
        let answer =
          q.correctAnswer ||
          q.answer ||
          q.correct_answer ||
          q.correctAnswerText ||
          q.correctOption ||
          q.answerKey ||
          q.key ||
          q.solution ||
          "";

        // For True/False questions, check if answer is in options array FIRST
        if (
          mappedType === "trueFalse" &&
          (!answer || answer === "") &&
          Array.isArray(q.options) &&
          q.options.length > 0
        ) {
          // Check if answer is specified as an index
          if (typeof q.correctAnswerIndex === "number") {
            const index =
              q.correctAnswerIndex >= 0
                ? q.correctAnswerIndex
                : q.correctAnswerIndex - 1;
            answer = q.options[index] || "";
          } else if (typeof q.correctIndex === "number") {
            const index =
              q.correctIndex >= 0 ? q.correctIndex : q.correctIndex - 1;
            answer = q.options[index] || "";
          }
          // Check if answer is "True" or "False" in options
          else if (
            q.options.includes("True") ||
            q.options.includes("true") ||
            q.options.includes("False") ||
            q.options.includes("false")
          ) {
            // Find which option is marked as correct
            if (
              q.correctAnswer === "True" ||
              q.correctAnswer === "true" ||
              q.correctAnswer === 0 ||
              q.correctAnswer === "0"
            ) {
              answer = q.options[0] || "True";
            } else if (
              q.correctAnswer === "False" ||
              q.correctAnswer === "false" ||
              q.correctAnswer === 1 ||
              q.correctAnswer === "1"
            ) {
              answer = q.options[1] || "False";
            }
          }
        }

        // For MCQ, if answer is empty but options exist, try to find it
        if (
          !answer &&
          mappedType === "mcq" &&
          Array.isArray(q.options) &&
          q.options.length > 0
        ) {
          // Check if answer is specified as an index (0-based or 1-based)
          if (typeof q.correctAnswerIndex === "number") {
            const index =
              q.correctAnswerIndex >= 0
                ? q.correctAnswerIndex
                : q.correctAnswerIndex - 1;
            answer = q.options[index] || "";
          } else if (typeof q.correctIndex === "number") {
            const index =
              q.correctIndex >= 0 ? q.correctIndex : q.correctIndex - 1;
            answer = q.options[index] || "";
          }
          // Check if answer is a letter (A, B, C, D) - map to index
          else if (
            typeof q.correctAnswer === "string" &&
            /^[A-D]$/i.test(q.correctAnswer)
          ) {
            const letterIndex =
              q.correctAnswer.toUpperCase().charCodeAt(0) - 65; // A=0, B=1, C=2, D=3
            answer = q.options[letterIndex] || q.correctAnswer;
          }
        }

        // For true/false, ensure boolean or string conversion
        if (mappedType === "trueFalse") {
          if (typeof answer === "boolean") {
            answer = answer.toString();
          } else if (typeof answer === "number") {
            // Handle numeric answers (0 = false, 1 = true)
            answer = answer === 1 || answer > 0 ? "true" : "false";
          } else if (answer && typeof answer === "string") {
            // Normalize true/false strings
            const lowerAnswer = answer.toLowerCase().trim();
            if (
              lowerAnswer === "true" ||
              lowerAnswer === "t" ||
              lowerAnswer === "yes" ||
              lowerAnswer === "y" ||
              lowerAnswer === "1"
            ) {
              answer = "true";
            } else if (
              lowerAnswer === "false" ||
              lowerAnswer === "f" ||
              lowerAnswer === "no" ||
              lowerAnswer === "n" ||
              lowerAnswer === "0"
            ) {
              answer = "false";
            }
          }

          // Enhanced logging for True/False answers
          if (!answer || (answer !== "true" && answer !== "false")) {
            console.error(
              `❌ [ERROR] True/False question #${
                idx + 1
              } is MISSING correctAnswer field. The AI must always return correctAnswer for True/False questions.`,
              {
                originalAnswer: q.correctAnswer || q.answer,
                extractedAnswer: answer,
                options: q.options,
                questionText: (q.questionText || q.question || "").substring(
                  0,
                  100
                ),
                rawQuestion: q,
              }
            );
            // Throw error - AI should have returned the answer
            // throw new Error(
            //   `True/False question #${
            //     idx + 1
            //   } is missing correctAnswer. The AI must always include correctAnswer field (either "true" or "false") for True/False questions.`
            // );
          } else {
            console.error(
              `✅ [TRUE/FALSE] Question #${idx + 1} answer extracted:`,
              {
                answer,
                originalAnswer: q.correctAnswer || q.answer,
                options: q.options,
              }
            );
          }
        }

        // Log warning if answer is missing
        if (
          !answer &&
          mappedType !== "subjective" &&
          mappedType !== "open" &&
          mappedType !== "longAnswer"
        ) {
          console.error(
            `⚠️ [WARNING] Question #${
              idx + 1
            } (${mappedType}) is missing correct answer:`,
            {
              questionText: (q.questionText || q.question || "").substring(
                0,
                100
              ),
              availableFields: Object.keys(q),
              rawQuestion: q,
            }
          );
        }

        return {
          id: `q_${Date.now()}_${idx}`,
          type: mappedType,
          question: q.questionText || q.question || "",
          options: q.options || [],
          answer: answer || "", // Ensure answer is always a string, even if empty
          marks: q.marks || 5,
          explanation: q.explanation || q.reason || q.details || undefined,
          difficulty: q.difficulty || "medium",
          context: "",
          imageUrl: q.imageUrl || undefined,
          videoUrl: q.videoUrl || undefined,
          metadata: {
            confidence: 0.6,
            source: "gemini",
          },
        } as GeneratedQuestion;
      });

      // Build conversation history
      const conversationHistory = [
        {
          role: "user" as const,
          content: customPrompt || "Generate questions",
          timestamp: Date.now(),
        },
        {
          role: "assistant" as const,
          content: JSON.stringify({
            questions: mapped.map((q) => ({
              type: q.type,
              question: q.question,
              answer: q.answer,
            })),
          }),
          timestamp: Date.now(),
        },
      ];

      return { questions: mapped, conversationHistory };
    } catch (error: any) {
      // Log actual error details
      console.error("❌ [GEMINI ERROR]:", {
        message: error.message,
        stack: error.stack,
        code: error.code,
        status: error.status,
        statusCode: error.statusCode,
        response: error.response?.data,
      });

      // Handle 503 Service Unavailable errors
      if (
        error.message?.includes("503") ||
        error.message?.includes("Service Unavailable") ||
        error.message?.includes("overloaded")
      ) {
        console.error(
          "⚠️ [503 ERROR] Model is overloaded. Consider using a different model or retrying later."
        );
        // Throw generic error for API response
        throw new Error(
          "Service temporarily unavailable. Please try again in a few moments."
        );
      }

      // If model not found, list available models
      if (
        error.message?.includes("not found") ||
        error.message?.includes("404")
      ) {
        console.error("🔍 Listing available models...");
        await this.listAvailableModels();
        // Throw generic error for API response
        throw new Error("Service configuration error. Please try again later.");
      }

      // For all other errors, throw generic error
      throw new Error(
        "An error occurred while processing your request. Please try again."
      );
    }
  }

  private adjustMarksToMatchTotal(
    questions: GeneratedQuestion[],
    targetTotal: number
  ): GeneratedQuestion[] {
    const currentTotal = questions.reduce((sum, q) => sum + (q.marks || 0), 0);

    console.log("🔍 [DEBUG] adjustMarksToMatchTotal - Starting adjustment:", {
      questionCount: questions.length,
      currentTotal,
      targetTotal,
      diff: targetTotal - currentTotal,
      questionsBefore: questions.map((q) => ({
        id: q.id,
        type: q.type,
        marks: q.marks,
      })),
    });

    if (currentTotal === targetTotal) {
      console.log(
        "🔍 [DEBUG] adjustMarksToMatchTotal - No adjustment needed, totals match!"
      );
      return questions;
    }

    const adjusted = questions.map((q) => ({ ...q }));
    const diff = targetTotal - currentTotal;

    console.log("🔍 [DEBUG] adjustMarksToMatchTotal - Adjustment needed:", {
      diff,
      action: diff > 0 ? "ADDING marks" : "REDUCING marks",
      ratio: targetTotal / currentTotal,
    });

    // Minimum marks per question type
    const minMarks: Record<string, number> = {
      mcq: 1,
      trueFalse: 1,
      true_false: 1,
      fillInTheBlank: 1,
      fill_in_the_blank: 1,
      shortAnswer: 1,
      short_answer: 1,
      longAnswer: 2,
      long_answer: 2,
    };

    if (diff > 0) {
      // Need to add marks - distribute proportionally
      const ratio = targetTotal / currentTotal;
      let newTotal = 0;
      adjusted.forEach((q) => {
        q.marks = Math.round((q.marks || 1) * ratio);
        newTotal += q.marks;
      });
      // Adjust for rounding differences
      const roundingDiff = targetTotal - newTotal;
      if (roundingDiff !== 0 && adjusted.length > 0) {
        const last = adjusted[adjusted.length - 1];
        if (last) {
          last.marks = (last.marks || 1) + roundingDiff;
        }
      }
    } else {
      // Need to reduce marks - reduce proportionally while respecting minimums
      const ratio = targetTotal / currentTotal;
      let newTotal = 0;
      adjusted.forEach((q) => {
        const typeKey = q.type.toString().toLowerCase();
        const min = minMarks[typeKey] || 1;
        const newValue = Math.max(min, Math.round((q.marks || 1) * ratio));
        q.marks = newValue;
        newTotal += newValue;
      });

      // If still over target, reduce more from questions with higher marks
      if (newTotal > targetTotal) {
        const excess = newTotal - targetTotal;
        let remaining = excess;
        // Sort by marks descending (highest first)
        const sorted = [...adjusted].sort(
          (a, b) => (b.marks || 0) - (a.marks || 0)
        );
        for (const q of sorted) {
          if (remaining <= 0) break;
          const typeKey = q.type.toString().toLowerCase();
          const min = minMarks[typeKey] || 1;
          const currentMarks = q.marks || 1;
          const canReduce = currentMarks - min;
          if (canReduce > 0) {
            const reduceBy = Math.min(remaining, canReduce);
            q.marks = currentMarks - reduceBy;
            remaining -= reduceBy;
          }
        }
      } else if (newTotal < targetTotal) {
        // Adjust for rounding differences when under target
        const roundingDiff = targetTotal - newTotal;
        if (adjusted.length > 0) {
          const last = adjusted[adjusted.length - 1];
          if (last) {
            last.marks = (last.marks || 1) + roundingDiff;
          }
        }
      }
    }

    // Ensure no marks below minimum
    adjusted.forEach((q) => {
      const typeKey = q.type.toString().toLowerCase();
      const min = minMarks[typeKey] || 1;
      const currentMarks = q.marks || 1;
      if (currentMarks < min) {
        q.marks = min;
      }
    });

    const finalTotal = adjusted.reduce((sum, q) => sum + (q.marks || 0), 0);
    console.log("🔍 [DEBUG] adjustMarksToMatchTotal - Final result:", {
      questionCount: adjusted.length,
      finalTotal,
      targetTotal,
      match: finalTotal === targetTotal,
      difference: finalTotal - targetTotal,
      questionsAfter: adjusted.map((q) => ({
        id: q.id,
        type: q.type,
        marks: q.marks,
        question: q.question.substring(0, 50) + "...",
      })),
    });

    console.error("📋 [FINAL] Complete Questions List:", {
      totalQuestions: adjusted.length,
      totalMarks: finalTotal,
      requestedTotalMarks: targetTotal,
      questions: adjusted.map((q) => ({
        id: q.id,
        type: q.type,
        question: q.question,
        marks: q.marks,
        difficulty: q.difficulty,
        answer: q.answer,
      })),
    });

    return adjusted;
  }

  private countByType(questions: GeneratedQuestion[]): any {
    const counts: any = {};
    Object.values(QuestionType).forEach((t) => {
      counts[t] = questions.filter((q) => q.type === t).length;
    });
    return counts;
  }

  private countByDifficulty(questions: GeneratedQuestion[]) {
    return {
      easy: questions.filter((q) => q.difficulty === "easy").length,
      medium: questions.filter((q) => q.difficulty === "medium").length,
      hard: questions.filter((q) => q.difficulty === "hard").length,
    };
  }

  private createChunk(
    type: "question" | "metadata" | "error" | "complete",
    data: any,
    sessionId?: string
  ): StreamingQuestionChunk {
    return {
      type,
      data,
      sessionId: sessionId || `session_${Date.now()}`,
      timestamp: new Date().toISOString(),
    };
  }
}

export const aiGeminiQuestionService = new AIGeminiQuestionService();
