import OpenAI from "openai";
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

// Initialize OpenAI with API key
const openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });

export class AIGeminiQuestionService1 {
  private vectorStore: SmartVectorStore;
  private config: ReturnType<typeof createSmartQuestionConfig>;

  constructor() {
    this.vectorStore = new SmartVectorStore();
    this.config = createSmartQuestionConfig();
  }

  // Helper method to list available models
  async listAvailableModels() {
    try {
      console.log("📋 Available GPT-5 models:");
      const commonModels = ["gpt-5", "gpt-5", "gpt-4o-mini"];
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
        vectorProvider: "openai",
        vectorReady: true,
        vectorStoreId: { $exists: true, $ne: null },
      } as any;

      const writeFilter = request.examId
        ? { examId: request.examId }
        : { storageFileId: request.fileId };

      let existingRun = await AIQuestionRunModel.findOne(writeFilter);

      if (existingRun && existingRun.vectorProvider !== "openai") {
        existingRun = null as any;
      }

      const hasVector = !!(
        existingRun?.vectorProvider === "openai" &&
        existingRun?.vectorReady &&
        existingRun.vectorStoreId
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

      // Model selection: Always use GPT-5-nano for better reasoning and relevance
      const questionCountThreshold =
        this.config.modelSelection?.questionCountThreshold || 40;
      const shouldUseGpt5Mini =
        requestedTotalQuestions >= questionCountThreshold;
      // Always use GPT-5-nano for better reasoning, relevance, and quality
      let selectedModel = shouldUseGpt5Mini ? "gpt-5" : "gpt-5"; // Always use GPT-5-nano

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
      let questionsResult = await this.generateWithOpenAI(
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
      let lastResponseId = questionsResult.responseId;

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

        questionsResult = await this.generateWithOpenAI(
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
            model: "gpt-5",
            questionCount: requestedTotalQuestions,
            totalMarks: requestedTotalMarks,
            previousResponseId: questionsResult.responseId,
          }
        );

        questions = questionsResult.questions;
        lastResponseId = questionsResult.responseId;

        // Fallback: retry with stronger prompt
        if (questions.length < requestedTotalQuestions) {
          console.error(
            `⚠️ [FALLBACK] Still missing questions after retry. Trying with stronger prompt...`
          );

          questionsResult = await this.generateWithOpenAI(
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
              model: "gpt-5",
              questionCount: requestedTotalQuestions,
              totalMarks: requestedTotalMarks,
              previousResponseId: questionsResult.responseId,
            }
          );

          questions = questionsResult.questions;
          lastResponseId = questionsResult.responseId;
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

      // Save conversation history and questions
      try {
        const initialHistory = (request.chatHistory || []).map((m) => ({
          role: m.role,
          content: m.content,
          timestamp: m.timestamp || Date.now(),
        }));

        const conversationHistory = [
          ...initialHistory,
          {
            role: "user" as const,
            content: request.customPrompt || "Generate questions",
            timestamp: Date.now(),
          },
          {
            role: "assistant" as const,
            content: JSON.stringify({
              questions: ensuredQuestions.map((q) => ({
                type: q.type,
                question: q.question,
                answer: q.answer,
              })),
            }),
            timestamp: Date.now(),
          },
        ];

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
              ...(lastResponseId ? { previousResponseId: lastResponseId } : {}),
            },
            $push: {
              conversationHistory: { $each: conversationHistory },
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
    examId?: string
  ): Promise<void> {
    console.error("🔍 [ENSURE EMBEDDINGS] Starting:", {
      fileId,
      fileName: fileContent.fileName,
      examId: examId || "none",
    });

    // Write filter: Use examId as PRIMARY key if provided, otherwise storageFileId
    const writeFilter = examId ? { examId } : { storageFileId: fileId };

    // Reuse filter: Check if ANY record with this storageFileId has a ready vector
    const reuseFilter = {
      storageFileId: fileId,
      vectorProvider: "openai",
      vectorReady: true,
      vectorStoreId: { $exists: true, $ne: null },
    } as any;

    // First check for exact match (same examId or storageFileId)
    let existing = await AIQuestionRunModel.findOne(writeFilter);

    // If no exact match but examId is provided, check for vector reuse from other exams
    if (!existing && examId) {
      existing = await AIQuestionRunModel.findOne(reuseFilter);
    }

    // If we found a ready vector (either exact match or reuse), copy it to the new examId
    if (
      existing?.vectorProvider === "openai" &&
      existing.vectorReady &&
      existing.vectorStoreId
    ) {
      console.error(
        "✅ [ENSURE EMBEDDINGS] Found existing vector, will reuse:",
        {
          vectorStoreId: existing.vectorStoreId,
          fromExamId: existing.examId,
          toExamId: examId || "none",
        }
      );

      // If this is a NEW examId, create a new record with the reused vector
      if (examId && existing.examId !== examId) {
        await AIQuestionRunModel.updateOne(
          writeFilter,
          {
            $set: {
              storageFileId: fileId,
              examId,
              vectorProvider: "openai",
              vectorStoreId: existing.vectorStoreId,
              openaiFileIds: existing.openaiFileIds,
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

    // Download raw file buffer to upload to OpenAI
    console.error(
      "📥 [ENSURE EMBEDDINGS] Downloading file from storage API..."
    );
    const fileBuffer = await storageApiService.downloadFileContent(fileId);
    const fileName = fileContent.fileName;

    let vectorStoreId = existing?.vectorStoreId || "";
    let openaiFileIds: string[] = existing?.openaiFileIds || [];

    // Verify existing vector store if present
    if (vectorStoreId) {
      try {
        await openai.vectorStores.retrieve(vectorStoreId);
      } catch {
        vectorStoreId = ""; // invalid, will recreate
      }
    }

    if (!vectorStoreId || openaiFileIds.length === 0) {
      console.error(
        "📤 [ENSURE EMBEDDINGS] Creating new OpenAI file and vector store..."
      );
      const tempPath = path.join(
        os.tmpdir(),
        `upload_${Date.now()}_${Math.random()
          .toString(36)
          .substring(7)}_${fileName}`
      );
      fs.writeFileSync(tempPath, fileBuffer);

      try {
        console.error("📤 [ENSURE EMBEDDINGS] Uploading to OpenAI...");
        const uploadedFile = await openai.files.create({
          file: fs.createReadStream(tempPath) as any,
          purpose: "assistants",
        });
        openaiFileIds = [uploadedFile.id];

        // Wait for file to process
        let fileStatus = uploadedFile.status;
        let attempts = 0;
        const maxAttempts = 60;
        while (
          fileStatus !== "processed" &&
          fileStatus !== "error" &&
          attempts < maxAttempts
        ) {
          await new Promise((r) => setTimeout(r, 2000));
          const info = await openai.files.retrieve(uploadedFile.id);
          fileStatus = (info as any).status;
          attempts++;
        }
        if (fileStatus === "error")
          throw new Error("OpenAI file processing failed");

        // Create vector store
        const vectorStore = await openai.vectorStores.create({
          name: `Quiz KB: ${fileName}`,
          file_ids: openaiFileIds,
        });

        vectorStoreId = vectorStore.id;

        // Wait for vector store to be ready
        let vsStatus = vectorStore.status as any;
        let vsAttempts = 0;
        const maxVS = 120;
        while (
          vsStatus !== "completed" &&
          vsStatus !== "expired" &&
          vsAttempts < maxVS
        ) {
          await new Promise((r) => setTimeout(r, 2000));
          const vsInfo = await openai.vectorStores.retrieve(vectorStoreId);
          vsStatus = (vsInfo as any).status;
          vsAttempts++;
        }
      } finally {
        try {
          if (fs.existsSync(tempPath)) {
            fs.unlinkSync(tempPath);
          }
        } catch {}
      }
    }

    // Save to MongoDB
    await AIQuestionRunModel.updateOne(
      writeFilter,
      {
        $set: {
          storageFileId: fileId,
          ...(examId ? { examId } : {}),
          vectorProvider: "openai",
          vectorStoreId,
          openaiFileIds,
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
  }

  private async generateWithOpenAI(
    context: string,
    questionType: QuestionType,
    customPrompt?: string,
    options?: any
  ): Promise<{ questions: GeneratedQuestion[]; responseId?: string }> {
    // Model selection: Always use GPT-5-nano
    const modelToUse =
      (options as any)?.model || this.config.openai?.model || "gpt-5";

    console.error("🤖 [GENERATE MODEL]:", {
      modelFromOptions: (options as any)?.model,
      modelFromConfig: this.config.openai?.model,
      selectedModel: modelToUse,
      questionCount: (options as any)?.questionCount || 0,
    });

    let content: string = "";
    let tools: any[] | undefined = undefined;
    let previousResponseId: string | undefined = undefined;
    let openaiFileIds: string[] = [];
    let vectorStoreId: string | undefined = undefined;
    let lastQuestionsCount = 0;
    let lastQuestions: any[] = [];

    try {
      // Use examId as PRIMARY key if provided, otherwise fall back to storageFileId
      const examId = (options as any)?.examId;
      const filter = examId
        ? { examId }
        : { storageFileId: (options || {}).fileId };

      let run = await AIQuestionRunModel.findOne(filter);
      if (run && run.vectorProvider !== "openai") {
        run = null as any;
      }

      if (run?.vectorStoreId && run.vectorReady) {
        vectorStoreId = run.vectorStoreId;
        tools = [
          { type: "file_search", vector_store_ids: [run.vectorStoreId] },
        ];
      } else {
        // Fallback: attempt reuse by storageFileId
        const reuseCandidate = await AIQuestionRunModel.findOne({
          storageFileId: (options || {}).fileId,
          vectorProvider: "openai",
          vectorReady: true,
          vectorStoreId: { $exists: true, $ne: null },
        });
        if (reuseCandidate) {
          vectorStoreId = reuseCandidate.vectorStoreId as any;
          tools = [
            {
              type: "file_search",
              vector_store_ids: [reuseCandidate.vectorStoreId],
            },
          ];
        }
      }

      if ((options as any)?.previousResponseId) {
        previousResponseId = (options as any).previousResponseId;
      } else if (run?.previousResponseId) {
        previousResponseId = run.previousResponseId;
      }

      if (run?.openaiFileIds) {
        openaiFileIds = run.openaiFileIds;
      }

      if (
        run?.lastGeneratedQuestions &&
        run.lastGeneratedQuestions.length > 0
      ) {
        lastQuestions = run.lastGeneratedQuestions;
        lastQuestionsCount = lastQuestions.length;
      }
    } catch (error: any) {
      console.error("❌ [ERROR] Failed to get vector store:", error);
    }

    if (!vectorStoreId && !tools) {
      throw new Error("OpenAI vector store not ready");
    }

    const fileName = (options || {}).fileName || "Document";

    // Use passed previousTotal if available (from outer function), otherwise use lastQuestionsCount
    const previousQuestionsCount =
      (options as any)?.previousTotal || lastQuestionsCount;
    const hasConvHistory =
      (options as any)?.hasConversationHistory ||
      (previousResponseId && lastQuestionsCount > 0);

    // Enhance prompt when we have conversation history
    let promptToUse = customPrompt || "Generate questions now.";

    const promptLower = (customPrompt || "").toLowerCase();
    const suggestsAdd =
      promptLower.includes("add") ||
      promptLower.includes("more") ||
      promptLower.includes("additional") ||
      promptLower.includes("append");

    if (hasConvHistory && previousQuestionsCount > 0 && suggestsAdd) {
      promptToUse = `${promptToUse}

      Important: You have ${previousQuestionsCount} existing questions in the conversation history above. When the user asks to add questions, you must return ALL ${previousQuestionsCount} existing questions PLUS the new questions requested. Your response should contain MORE than ${previousQuestionsCount} questions total.`;
    }

    const subjectName = (options as any)?.subjectName;
    const difficulty = (options as any)?.difficulty;
    const rawTotalMarks = (options as any)?.totalMarks;
    const apiTotalMarks =
      rawTotalMarks !== undefined && rawTotalMarks !== null
        ? typeof rawTotalMarks === "string"
          ? parseInt(rawTotalMarks, 10)
          : Number(rawTotalMarks)
        : undefined;

    const validApiTotalMarks =
      apiTotalMarks !== undefined && !isNaN(apiTotalMarks)
        ? apiTotalMarks
        : undefined;

    const instructions = buildDynamicBasePrompt(
      `Document: ${fileName}. Use file_search automatically when generating questions.`,
      promptToUse,
      subjectName,
      difficulty,
      validApiTotalMarks
    );

    // Build input message for Responses API
    const isFirstMessage = !previousResponseId;
    const enhancedPrompt = promptToUse;

    // Validate prompt is not empty
    if (
      !enhancedPrompt ||
      typeof enhancedPrompt !== "string" ||
      enhancedPrompt.trim().length === 0
    ) {
      throw new Error("Prompt cannot be empty for OpenAI API call");
    }

    const currentMessageContent: Array<{
      type: "input_text" | "input_file";
      text?: string;
      file_id?: string;
    }> = [
      {
        type: "input_text" as const,
        text: enhancedPrompt,
      },
    ];

    // Add file attachment only for the first message
    if (isFirstMessage && openaiFileIds.length > 0) {
      currentMessageContent.push({
        type: "input_file" as const,
        file_id: openaiFileIds[0],
      });
    }

    // Validate currentMessageContent is not empty
    if (!currentMessageContent || currentMessageContent.length === 0) {
      throw new Error("Message content cannot be empty for OpenAI API call");
    }

    // Validate that at least one content item has text
    const hasTextContent = currentMessageContent.some(
      (item) =>
        item.type === "input_text" && item.text && item.text.trim().length > 0
    );
    if (!hasTextContent) {
      throw new Error(
        "At least one text content item is required for OpenAI API call"
      );
    }

    // OpenAI Responses API only supports 'user' role in input array
    // System instructions go in the 'instructions' parameter
    const userInput = [
      {
        role: "user" as const,
        content: currentMessageContent,
      },
    ];

    // Validate userInput structure
    if (!userInput || userInput.length === 0) {
      throw new Error("User input cannot be empty for OpenAI API call");
    }
    if (!userInput[0] || !userInput[0].content) {
      throw new Error("User input[0].content is required for OpenAI API call");
    }
    if (
      !Array.isArray(userInput[0].content) ||
      userInput[0].content.length === 0
    ) {
      throw new Error(
        "User input[0].content must be a non-empty array for OpenAI API call"
      );
    }

    console.error("🔍 [DEBUG] OpenAI API input structure:", {
      userInputLength: userInput.length,
      firstInputHasRole: !!userInput[0]?.role,
      firstInputHasContent: !!userInput[0]?.content,
      contentArrayLength: Array.isArray(userInput[0]?.content)
        ? userInput[0].content.length
        : 0,
      contentTypes: Array.isArray(userInput[0]?.content)
        ? userInput[0].content.map((item: any) => item.type)
        : [],
      hasText: Array.isArray(userInput[0]?.content)
        ? userInput[0].content.some(
            (item: any) => item.type === "input_text" && item.text
          )
        : false,
      textPreview: Array.isArray(userInput[0]?.content)
        ? userInput[0].content
            .find((item: any) => item.type === "input_text")
            ?.text?.substring(0, 100)
        : undefined,
    });

    // Ensure tools are always provided if vector store exists
    if (!tools && vectorStoreId) {
      tools = [{ type: "file_search", vector_store_ids: [vectorStoreId] }];
    }

    if (!tools) {
      throw new Error(
        "No file_search tool available - vector store may not be ready"
      );
    }

    // gpt-5-nano doesn't support temperature parameter
    const isGpt5Nano = modelToUse === "gpt-5";

    // Calculate safe max_output_tokens
    const requestedMaxTokens =
      this.config.openai?.maxCompletionTokens ||
      this.config.openai?.maxTokens ||
      (isGpt5Nano ? 160000 : 20000);

    const safeMaxOutputTokens = this.calculateSafeMaxOutputTokens(
      modelToUse,
      instructions,
      userInput,
      requestedMaxTokens
    );

    // Build API parameters
    const apiParams: any = {
      model: modelToUse,
      input: userInput as any,
      instructions,
      tools: tools || undefined,
      previous_response_id: previousResponseId,
      max_output_tokens: safeMaxOutputTokens,
    };

    if (!isGpt5Nano) {
      apiParams.temperature = this.config.openai?.temperature ?? 0.3;
    }

    let response;
    try {
      response = await openai.responses.create(apiParams);
    } catch (error: any) {
      console.error("❌ [ERROR] OpenAI API call failed:", error.message);
      throw error;
    }

    // Extract content from Responses API output
    const outputArray = (response as any).output || [];
    let messageItem = outputArray.find((item: any) => item.type === "message");

    if (!messageItem && outputArray.length > 0) {
      const firstItem = outputArray[0];
      if ("content" in firstItem) {
        messageItem = firstItem;
      }
    }

    if (messageItem && "content" in messageItem) {
      const outputContent = (messageItem as any).content;
      console.error("🔍 [DEBUG] Output content type:", {
        isArray: Array.isArray(outputContent),
        isString: typeof outputContent === "string",
        type: typeof outputContent,
        keys:
          !Array.isArray(outputContent) && typeof outputContent === "object"
            ? Object.keys(outputContent)
            : [],
      });

      if (Array.isArray(outputContent)) {
        content = outputContent
          .map((c: any) => {
            if (c.type === "output_text" && c.text) return String(c.text);
            if (c.type === "text" && c.text) return String(c.text);
            if (typeof c === "string") return c;
            if (c.text) return String(c.text);
            return "";
          })
          .join("");
      } else if (typeof outputContent === "string") {
        content = outputContent;
      } else if (typeof outputContent === "object" && outputContent !== null) {
        // If it's an object, try to extract text or stringify it
        if (outputContent.text) {
          content = String(outputContent.text);
        } else if (outputContent.content) {
          content =
            typeof outputContent.content === "string"
              ? outputContent.content
              : JSON.stringify(outputContent.content);
        } else {
          // Last resort: stringify the object
          content = JSON.stringify(outputContent);
        }
      } else {
        content = String(outputContent || "");
      }
    } else {
      if ((response as any).output_text) {
        const outputText = (response as any).output_text;
        content =
          typeof outputText === "string"
            ? outputText
            : JSON.stringify(outputText);
      } else if ((response as any).text) {
        const text = (response as any).text;
        content = typeof text === "string" ? text : JSON.stringify(text);
      } else {
        console.error("❌ [ERROR] No content found in response:", {
          hasMessageItem: !!messageItem,
          messageItemStructure: messageItem,
          hasOutputText: !!(response as any).output_text,
          hasText: !!(response as any).text,
          outputArrayLength: outputArray.length,
          outputArrayStructure: outputArray.map((item: any) => ({
            type: item.type,
            keys: Object.keys(item),
            hasContent: "content" in item,
          })),
        });
        const responseId = (response as any)?.id;
        return { questions: [], responseId };
      }
    }

    if (!content || typeof content !== "string") {
      console.error("❌ [ERROR] Content is not a string:", {
        content,
        type: typeof content,
        isNull: content === null,
        isUndefined: content === undefined,
      });
      const responseId = (response as any)?.id;
      return { questions: [], responseId };
    }

    let cleaned = content.trim();

    // Debug: Log raw response from OpenAI
    console.error("🔍 [OPENAI RAW RESPONSE]:", {
      contentLength: content.length,
      contentPreview: content.substring(0, 500),
      contentEnd: content.substring(Math.max(0, content.length - 200)),
      hasJsonStart: content.includes("{"),
      hasJsonEnd: content.includes("}"),
      hasQuestionsKey: content.includes('"questions"'),
      firstBracePos: content.indexOf("{"),
      lastBracePos: content.lastIndexOf("}"),
    });

    // Remove markdown code blocks
    if (cleaned.startsWith("```json")) {
      cleaned = cleaned.replace(/^```json\s*/, "").replace(/```\s*$/, "");
    } else if (cleaned.startsWith("```")) {
      cleaned = cleaned.replace(/^```\s*/, "").replace(/```\s*$/, "");
    }

    // Extract JSON object/array - handle both object and array formats
    // OpenAI might return: {"questions": [...]} OR [{...}, {...}]
    const arrayStart = cleaned.indexOf("[");
    const objectStart = cleaned.indexOf("{");

    let jsonStart: number;
    let jsonEnd: number = -1;

    // Check if response starts with array (OpenAI might return [{...}, {...}])
    if (arrayStart !== -1 && (objectStart === -1 || arrayStart < objectStart)) {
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
    console.error("🔍 [OPENAI EXTRACTED JSON]:", {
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
    let parsed: any = {};
    try {
      // Remove trailing commas in arrays and objects
      cleaned = cleaned.replace(/,(\s*[}\]])/g, "$1");
      // Fix double commas
      cleaned = cleaned.replace(/,\s*,/g, ",");
      // Trim any trailing whitespace (but keep the JSON structure)
      cleaned = cleaned.trim();

      parsed = JSON.parse(cleaned);
      console.error("✅ [DEBUG] JSON parsed successfully");
    } catch (parseError: any) {
      console.error("❌ [ERROR] JSON parse failed:", parseError.message);
      console.error(
        "🔍 [DEBUG] Failed to parse content:",
        cleaned.substring(0, 500)
      );
      console.error("🔍 [DEBUG] Full content length:", cleaned.length);

      // Attempt simple bracket repair if truncated
      try {
        const openCurly = (cleaned.match(/\{/g) || []).length;
        const closeCurly = (cleaned.match(/\}/g) || []).length;
        const openSquare = (cleaned.match(/\[/g) || []).length;
        const closeSquare = (cleaned.match(/\]/g) || []).length;
        let repaired = cleaned;
        if (openCurly > closeCurly || openSquare > closeSquare) {
          const needCurly = Math.max(0, openCurly - closeCurly);
          const needSquare = Math.max(0, openSquare - closeSquare);
          repaired = repaired + "}".repeat(needCurly) + "]".repeat(needSquare);
          console.error("🛠️ [DEBUG] Bracket repair applied:", {
            needCurly,
            needSquare,
          });
          try {
            parsed = JSON.parse(repaired);
            console.error("✅ [DEBUG] Parsed after bracket repair");
          } catch (repairError: any) {
            console.error("❌ [REPAIR FAILED]:", repairError.message);
          }
        }
      } catch (repairAttemptError: any) {
        console.error(
          "❌ [REPAIR ATTEMPT FAILED]:",
          repairAttemptError.message
        );
      }

      // If still not parsed, try to extract questions from incomplete JSON
      if (!parsed || Object.keys(parsed).length === 0) {
        console.error(
          "🔍 [EXTRACT] Attempting to extract questions from incomplete JSON..."
        );

        // Try to extract complete question objects from the questions array
        const questionsMatch = cleaned.match(/"questions"\s*:\s*\[([\s\S]*)/);
        if (questionsMatch) {
          const questionsContent = questionsMatch[1];
          const extractedQuestions: any[] = [];

          // Find all complete question objects by matching balanced braces
          let depth = 0;
          let startIdx = -1;
          let inString = false;
          let escapeNext = false;

          for (let i = 0; i < questionsContent.length; i++) {
            const char = questionsContent[i];

            if (escapeNext) {
              escapeNext = false;
              continue;
            }

            if (char === "\\") {
              escapeNext = true;
              continue;
            }

            if (char === '"' && !escapeNext) {
              inString = !inString;
              continue;
            }

            if (!inString) {
              if (char === "{") {
                if (depth === 0) {
                  startIdx = i;
                }
                depth++;
              } else if (char === "}") {
                depth--;
                if (depth === 0 && startIdx !== -1) {
                  // Found complete question object
                  const questionStr = questionsContent.substring(
                    startIdx,
                    i + 1
                  );
                  try {
                    const questionObj = JSON.parse(questionStr);
                    if (
                      questionObj.questionText ||
                      questionObj.question ||
                      questionObj.questionType
                    ) {
                      extractedQuestions.push(questionObj);
                      console.error(
                        `✅ [EXTRACT] Extracted question ${extractedQuestions.length}`
                      );
                    }
                  } catch (e) {
                    // Skip invalid question
                  }
                  startIdx = -1;
                }
              }
            }
          }

          if (extractedQuestions.length > 0) {
            parsed = { questions: extractedQuestions };
            console.error(
              `✅ [EXTRACT] Successfully extracted ${extractedQuestions.length} questions from incomplete JSON`
            );
          }
        }

        // Fallback: try to find and extract single JSON object
        if (!parsed || Object.keys(parsed).length === 0) {
          const jsonMatch = cleaned.match(/\{[\s\S]*?\}/);
          if (jsonMatch) {
            console.error(
              "🔍 [DEBUG] Found JSON-like pattern, attempting to extract..."
            );
            try {
              parsed = JSON.parse(jsonMatch[0]);
              console.error("✅ [DEBUG] Successfully parsed extracted JSON");
            } catch (retryError: any) {
              console.error(
                "❌ [ERROR] Failed to parse extracted JSON:",
                retryError.message
              );
            }
          }
        }
      }

      // If still no parsed data, throw error
      if (!parsed || Object.keys(parsed).length === 0) {
        throw new Error(
          `Failed to parse JSON response: ${parseError.message}. Raw content length: ${content.length}`
        );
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
    console.error("🔍 [OPENAI PARSED QUESTIONS]:", {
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
          const letterIndex = q.correctAnswer.toUpperCase().charCodeAt(0) - 65; // A=0, B=1, C=2, D=3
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
          source: "openai",
        },
      } as GeneratedQuestion;
    });

    const responseId = (response as any)?.id;
    return { questions: mapped, responseId };
  }

  private calculateSafeMaxOutputTokens(
    model: string,
    instructions: string,
    userInput: any[],
    requestedMaxTokens?: number
  ): number {
    // Model context limits (in tokens)
    const modelContextLimits: Record<string, number> = {
      "gpt-5": 200000,
      "gpt-4o": 128000,
      "gpt-4o-mini": 128000,
      "gpt-4": 8192,
      "gpt-4-turbo": 128000,
      "gpt-3.5-turbo": 16385,
    };

    // Get model context limit
    const contextLimit =
      modelContextLimits[model] ||
      modelContextLimits[model.split("-")[0] + "-4o"] ||
      128000;

    // Rough estimate: ~4 characters per token
    const estimateTokens = (text: string): number => {
      return Math.ceil(text.length / 4);
    };

    // Estimate prompt tokens
    const instructionsTokens = estimateTokens(instructions);
    const userInputText = JSON.stringify(userInput);
    const userInputTokens = estimateTokens(userInputText);

    // Add safety margin (10% of context)
    const safetyMargin = Math.floor(contextLimit * 0.1);
    const estimatedPromptTokens = instructionsTokens + userInputTokens;
    const reservedTokens = estimatedPromptTokens + safetyMargin;

    // Calculate safe max output tokens
    const availableForOutput = contextLimit - reservedTokens;

    // Use requested value if provided, but cap it to safe limit
    const requested = requestedMaxTokens || 20000;
    const safeMaxTokens = Math.min(
      requested,
      Math.max(availableForOutput, 15000)
    );

    return safeMaxTokens;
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

export const aiGeminiQuestionService1 = new AIGeminiQuestionService1();
