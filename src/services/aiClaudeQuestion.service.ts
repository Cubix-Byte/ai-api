import Anthropic from "@anthropic-ai/sdk";
import axios from "axios";
import FormData from "form-data";
import { SmartVectorStore } from "./smartVectorStore.service";
import { fileProcessingService } from "./fileProcessing.service";
import { storageApiService } from "./storageApi.service";
import { createSmartQuestionConfig } from "../config/smartQuestion.config";
import { AIQuestionRunModel } from "../models/AIQuestionRun";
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

// Initialize Claude client
const anthropic = new Anthropic({
  apiKey: process.env.ANTHROPIC_API_KEY || "",
});

export class AIClaudeQuestionService {
  private vectorStore: SmartVectorStore;
  private config: ReturnType<typeof createSmartQuestionConfig>;

  constructor() {
    this.vectorStore = new SmartVectorStore();
    this.config = createSmartQuestionConfig();
  }

  async *generateSmartQuestions(
    request: SmartQuestionRequest
  ): AsyncGenerator<StreamingQuestionChunk, void, unknown> {
    const sessionId = `session_${Date.now()}_${Math.random()
      .toString(36)
      .substr(2, 9)}`;

    try {
      // 1) Check for existing document processing
      const writeFilter = request.examId
        ? { examId: request.examId }
        : { storageFileId: request.fileId };

      let existingRun = await AIQuestionRunModel.findOne(writeFilter);

      if (existingRun && existingRun.vectorProvider !== "claude") {
        existingRun = null as any;
      }

      const hasDocument = !!(
        existingRun?.vectorProvider === "claude" &&
        existingRun?.vectorReady &&
        (existingRun.claudeFileId || existingRun.claudeDocumentContent)
      );

      console.error("📄 [hasDocument] hasDocument:", hasDocument);
      let fileContent: FileContent;

      if (hasDocument) {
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
          content: "", // Not needed when using Claude file_id
          mimeType,
          fileSize,
        };
      } else {
        // Slow path: prepare document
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
          await this.prepareDocumentForClaude(
            request.fileId,
            fileContent,
            request.examId
          );
        } catch (embedError: any) {
          console.error("❌ [DOCUMENT ERROR]:", {
            message: embedError.message,
            stack: embedError.stack,
          });

          yield this.createChunk(
            "error",
            "An error occurred while preparing the document. Please try again.",
            sessionId
          );
          return;
        }

        // Reload file metadata after preparation
        const updatedRun = await AIQuestionRunModel.findOne(writeFilter);
        if (updatedRun?.claudeFileId) {
          // File is ready, no need to load content
          console.error(
            "✅ [FILE READY] Claude file_id:",
            updatedRun.claudeFileId
          );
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

      // Model selection: Use Claude Sonnet 4.5 for best reasoning
      const selectedModel = "claude-sonnet-4-20250514"; // "claude-sonnet-4-5-20250929";

      console.error("🤖 [MODEL SELECTION]:", {
        requestedTotalQuestions,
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
      let questionsResult = await this.generateWithClaude(
        "", // Content not needed when using file_id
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

        questionsResult = await this.generateWithClaude(
          "", // Content not needed when using file_id
          primaryType,
          enhancedPrompt,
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
            conversationHistory,
          }
        );

        questions = questionsResult.questions;
        conversationHistory = questionsResult.conversationHistory;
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
      console.error("❌ [CLAUDE GENERATE ERROR]:", {
        message: error.message,
        stack: error.stack,
      });

      yield this.createChunk(
        "error",
        "An error occurred while generating questions. Please try again.",
        sessionId
      );
    }
  }

  private async prepareDocumentForClaude(
    fileId: string,
    fileContent: FileContent,
    examId?: string
  ): Promise<void> {
    console.error("📄 [PREPARE DOCUMENT] Starting:", {
      fileId,
      fileName: fileContent.fileName,
      examId: examId || "none",
    });

    const writeFilter = examId ? { examId } : { storageFileId: fileId };
    const reuseFilter = {
      storageFileId: fileId,
      vectorProvider: "claude",
      vectorReady: true,
      claudeFileId: { $exists: true, $ne: null },
    } as any;

    let existing = await AIQuestionRunModel.findOne(writeFilter);

    if (!existing && examId) {
      existing = await AIQuestionRunModel.findOne(reuseFilter);
    }

    if (
      existing?.vectorProvider === "claude" &&
      existing.vectorReady &&
      existing.claudeFileId
    ) {
      console.error(
        "✅ [PREPARE DOCUMENT] Reusing existing Claude file_id:",
        existing.claudeFileId
      );

      if (examId && existing.examId !== examId) {
        await AIQuestionRunModel.updateOne(
          writeFilter,
          {
            $set: {
              storageFileId: fileId,
              examId,
              vectorProvider: "claude",
              claudeFileId: existing.claudeFileId,
              claudeDocumentMimeType:
                existing.claudeDocumentMimeType || fileContent.mimeType,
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

    // Download file
    console.error("📥 [PREPARE DOCUMENT] Downloading file...");
    const fileBuffer = await storageApiService.downloadFileContent(fileId);

    // Upload to Claude Files API
    console.error("📤 [PREPARE DOCUMENT] Uploading to Claude Files API...");
    let claudeFileId: string;

    try {
      // Use FormData to upload file to Claude Files API
      // Note: Anthropic SDK may not have files.create, so we use direct HTTP call
      const formData = new FormData();
      formData.append("file", fileBuffer, {
        filename: fileContent.fileName,
        contentType: fileContent.mimeType,
      });

      // Use axios for HTTP call to Claude Files API
      const response = await axios.post(
        "https://api.anthropic.com/v1/files",
        formData,
        {
          headers: {
            "x-api-key": process.env.ANTHROPIC_API_KEY || "",
            "anthropic-version": "2023-06-01",
            "anthropic-beta": "files-api-2025-04-14",
            ...formData.getHeaders(),
          },
        }
      );

      const uploadData = response.data as {
        id: string;
        name?: string;
        size_bytes?: number;
      };
      claudeFileId = uploadData.id;
      console.error("✅ [PREPARE DOCUMENT] File uploaded to Claude:", {
        fileId: claudeFileId,
        fileName: uploadData.name,
        size: uploadData.size_bytes,
      });
    } catch (uploadError: any) {
      console.error("❌ [PREPARE DOCUMENT] Failed to upload to Claude:", {
        error: uploadError.message,
        stack: uploadError.stack,
        response: uploadError.response?.data,
      });
      throw new Error(
        `Failed to upload file to Claude: ${uploadError.message}`
      );
    }

    // Save to MongoDB
    await AIQuestionRunModel.updateOne(
      writeFilter,
      {
        $set: {
          storageFileId: fileId,
          ...(examId ? { examId } : {}),
          vectorProvider: "claude",
          claudeFileId: claudeFileId,
          claudeDocumentMimeType: fileContent.mimeType,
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

    console.error("✅ [PREPARE DOCUMENT] Complete! File ID:", claudeFileId);
  }

  private async generateWithClaude(
    documentContent: string,
    questionType: QuestionType,
    customPrompt?: string,
    options?: any
  ): Promise<{ questions: GeneratedQuestion[]; conversationHistory: any[] }> {
    const modelToUse = (options as any)?.model || "claude-sonnet-4-20250514"; // "claude-sonnet-4-5-20250929";

    console.error("🤖 [GENERATE MODEL]:", {
      selectedModel: modelToUse,
      questionCount: (options as any)?.questionCount || 0,
    });

    // Get document from database
    const examId = (options as any)?.examId;
    const filter = examId
      ? { examId }
      : { storageFileId: (options || {}).fileId };

    const run = await AIQuestionRunModel.findOne(filter);

    if (
      !run?.vectorReady ||
      (!run.claudeFileId && !run.claudeDocumentContent)
    ) {
      throw new Error("Document not ready for Claude - file not uploaded");
    }

    // Prefer file_id over legacy content (unless forced to use base64)
    const claudeFileId = run.claudeFileId;
    const forceBase64 = (options as any)?.forceBase64 || false;
    let useFileId = !!claudeFileId && !forceBase64;

    const fileName = (options || {}).fileName || "Document";
    const subjectName = (options as any)?.subjectName;
    const difficulty = (options as any)?.difficulty;
    const totalMarks = (options as any)?.totalMarks;
    const previousQuestionsCount = (options as any)?.previousTotal || 0;
    const hasConvHistory = (options as any)?.hasConversationHistory || false;

    // Build prompt
    let promptToUse = customPrompt || "Generate questions now.";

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
    }

    let instructions = buildDynamicBasePrompt(
      `Document: ${fileName}. Use the provided document to generate accurate questions based on its content.`,
      promptToUse,
      subjectName,
      difficulty,
      totalMarks
    );

    // Get conversation history
    let previousHistory = (options as any)?.conversationHistory || [];

    // Add previous questions to history if needed
    if (previousQuestionsCount > 0) {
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

          const hasPreviousQuestionsInHistory = previousHistory.some(
            (msg: any) => {
              if (msg.role === "assistant" && msg.content) {
                try {
                  const parsed = JSON.parse(msg.content);
                  return (
                    parsed.questions &&
                    Array.isArray(parsed.questions) &&
                    parsed.questions.length > 0
                  );
                } catch {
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
              "📝 [HISTORY] Added previous questions to conversation history"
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

    // Build messages array for Claude
    const messages: Anthropic.MessageParam[] = [];

    // Add conversation history
    if (previousHistory.length > 0) {
      previousHistory.forEach((msg: any) => {
        messages.push({
          role: msg.role === "assistant" ? "assistant" : "user",
          content: msg.content,
        });
      });
    }

    // Add current message with document
    // Use file_id references when available (requires beta header)
    const currentContent: Array<
      | Anthropic.TextBlockParam
      | Anthropic.ImageBlockParam
      | Anthropic.DocumentBlockParam
    > = [];

    if (!run) {
      throw new Error("Document run not found");
    }

    const mimeType = run.claudeDocumentMimeType || "application/pdf";

    // Use file_id reference - verify file exists, re-upload if not found (no base64 fallback)
    if (useFileId && claudeFileId) {
      // Try to verify file exists by attempting to get metadata
      let fileExists = false;
      let fileIdToUse = claudeFileId;

      try {
        // Use axios to verify file exists
        try {
          const verifyResponse = await axios.get(
            `https://api.anthropic.com/v1/files/${claudeFileId}`,
            {
              headers: {
                "x-api-key": process.env.ANTHROPIC_API_KEY || "",
                "anthropic-version": "2023-06-01",
                "anthropic-beta": "files-api-2025-04-14",
              },
            }
          );
          fileExists = verifyResponse.status === 200;
        } catch (verifyError: any) {
          // If 404, file doesn't exist - we'll re-upload
          if (verifyError.response?.status === 404) {
            console.error(
              `⚠️ [CLAUDE] File ${claudeFileId} not found in Claude storage (404), re-uploading...`
            );
            fileExists = false;
          } else {
            // For other errors (network, auth, etc.), throw immediately
            throw verifyError;
          }
        }

        if (!fileExists) {
          console.error(
            `⚠️ [CLAUDE] File ${claudeFileId} not found in Claude storage, re-uploading...`
          );

          // Re-upload the file
          try {
            const fileBuffer = await storageApiService.downloadFileContent(
              (options || {}).fileId
            );

            const reuploadFormData = new FormData();
            reuploadFormData.append("file", fileBuffer, {
              filename: fileName,
              contentType: mimeType,
            });

            const uploadResponse = await axios.post(
              "https://api.anthropic.com/v1/files",
              reuploadFormData,
              {
                headers: {
                  "x-api-key": process.env.ANTHROPIC_API_KEY || "",
                  "anthropic-version": "2023-06-01",
                  "anthropic-beta": "files-api-2025-04-14",
                  ...reuploadFormData.getHeaders(),
                },
              }
            );

            const uploadData = uploadResponse.data as {
              id: string;
              name?: string;
              size_bytes?: number;
            };
            fileIdToUse = uploadData.id;

            // Update database with new file_id
            await AIQuestionRunModel.updateOne(filter, {
              $set: { claudeFileId: fileIdToUse },
            });

            console.error(
              "✅ [CLAUDE] File re-uploaded successfully:",
              fileIdToUse
            );
            fileExists = true;
          } catch (reuploadError: any) {
            console.error(
              "❌ [CLAUDE] Failed to re-upload file:",
              reuploadError.message
            );
            throw new Error(
              `File not found and re-upload failed: ${reuploadError.message}`
            );
          }
        }
      } catch (verifyError: any) {
        // Only throw if it's not a handled 404
        if (verifyError.response?.status !== 404) {
          console.error(
            "❌ [CLAUDE] Failed to verify file existence:",
            verifyError.message
          );
          throw new Error(`Failed to verify file: ${verifyError.message}`);
        }
        // If it's a 404, we've already handled it above, so continue
      }

      if (fileExists) {
        console.error("✅ [CLAUDE] Using file_id reference:", fileIdToUse);

        if (mimeType === "application/pdf" || mimeType === "text/plain") {
          // Use document block for PDFs and text files
          currentContent.push({
            type: "document",
            source: {
              type: "file",
              file_id: fileIdToUse,
            } as any, // Beta API type: BetaFileDocumentSource
          } as any); // Beta API type: BetaDocumentBlock
        } else if (mimeType.startsWith("image/")) {
          // Use image block for images
          currentContent.push({
            type: "image",
            source: {
              type: "file",
              file_id: fileIdToUse,
            } as any, // Beta API type: BetaFileImageSource
          } as any); // Beta API type: BetaImageBlockParam
        } else {
          // For other file types, try document block
          currentContent.push({
            type: "document",
            source: {
              type: "file",
              file_id: fileIdToUse,
            } as any,
          } as any);
        }
      } else {
        throw new Error("File not found and could not be re-uploaded");
      }
    } else {
      throw new Error("No file_id available - file must be uploaded first");
    }

    // Add instructions
    currentContent.push({
      type: "text",
      text: instructions,
    });

    messages.push({
      role: "user",
      content: currentContent,
    });

    try {
      // Generate with Claude
      // Use beta header when using file_id references (required by Files API)
      const useBetaHeader =
        useFileId &&
        claudeFileId &&
        currentContent.some((block: any) => block.source?.type === "file");

      const response = await anthropic.messages.create(
        {
          model: modelToUse, // ex: "claude-3-7-sonnet"
          max_tokens: 16384, // Increased from 8000 for better responses
          // temperature: 0.1,
          thinking: {
            type: "enabled",
            budget_tokens: 10000,
          },
          // NOTE: Claude API does NOT support:
          // - frequency_penalty (OpenAI only)
          // - presence_penalty (OpenAI only)
          // - top_p (Claude uses temperature instead)
          // - thinking parameter (requires beta API)
          messages: messages,
          // messages: [
          //   {
          //     role: "system",
          //     content: systemPrompt, // your long exam-generation system prompt
          //   },
          //   {
          //     role: "user",
          //     content: userPrompt, // "Generate 10 MCQs..." etc
          //   },
          // ],
        },
        useBetaHeader
          ? {
              headers: {
                "anthropic-beta": "files-api-2025-04-14",
              },
            }
          : undefined
      );

      // const response = await anthropic.messages.create(
      //   {
      //     model: modelToUse,
      //     max_tokens: 16384,
      //     temperature: 0.1,
      //     messages,
      //   },
      //   useBetaHeader
      //     ? {
      //         headers: {
      //           "anthropic-beta": "files-api-2025-04-14",
      //         },
      //       }
      //     : undefined
      // );

      // Extract text from response
      const textContent = response.content
        .filter((block: any) => block.type === "text")
        .map((block: any) => (block as any).text)
        .join("\n");

      console.error("📝 [CLAUDE RAW RESPONSE]:", {
        contentLength: textContent.length,
        contentPreview: textContent.substring(0, 500),
      });

      // Parse JSON response
      let parsed = this.parseClaudeResponse(textContent);

      // Map to GeneratedQuestion format
      const mapped = this.mapToGeneratedQuestions(
        parsed,
        questionType,
        (options as any)?.questionCount || 0
      );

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
      console.error("❌ [CLAUDE ERROR]:", {
        message: error.message,
        stack: error.stack,
      });

      // If file not found error, try to re-upload
      if (
        error.message?.includes("File not found") &&
        useFileId &&
        claudeFileId
      ) {
        console.error(
          "🔄 [CLAUDE] File not found during API call, will retry with re-upload..."
        );

        // Clear invalid file_id and retry (re-upload logic is in the main flow)
        await AIQuestionRunModel.updateOne(filter, {
          $unset: { claudeFileId: "" },
        });

        // Retry - will trigger re-upload in the main flow
        return this.generateWithClaude(
          documentContent,
          questionType,
          customPrompt,
          options
        );
      }

      throw new Error(
        "An error occurred while processing your request. Please try again."
      );
    }
  }

  private parseClaudeResponse(content: string): any {
    let cleaned = content.trim();

    // Remove markdown code blocks
    if (cleaned.startsWith("```json")) {
      cleaned = cleaned.replace(/^```json\s*/, "").replace(/```\s*$/, "");
    } else if (cleaned.startsWith("```")) {
      cleaned = cleaned.replace(/^```\s*/, "").replace(/```\s*$/, "");
    }

    // Extract JSON
    const arrayStart = cleaned.indexOf("[");
    const objectStart = cleaned.indexOf("{");

    let jsonStart: number;
    let jsonEnd: number = -1;

    if (arrayStart !== -1 && (objectStart === -1 || arrayStart < objectStart)) {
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
    } else {
      jsonStart = objectStart;
      if (jsonStart === -1) {
        throw new Error("No JSON found in response");
      }

      let braceCount = 0;
      for (let i = jsonStart; i < cleaned.length; i++) {
        if (cleaned[i] === "{") braceCount++;
        if (cleaned[i] === "}") braceCount--;
        if (braceCount === 0) {
          jsonEnd = i;
          break;
        }
      }
    }

    cleaned = cleaned.substring(jsonStart, jsonEnd + 1);
    cleaned = cleaned.replace(/,(\s*[}\]])/g, "$1");
    cleaned = cleaned.replace(/,\s*,/g, ",");

    return JSON.parse(cleaned);
  }

  private mapToGeneratedQuestions(
    parsed: any,
    questionType: QuestionType,
    requestedCount: number
  ): GeneratedQuestion[] {
    let arr: any[] = [];

    if (Array.isArray(parsed)) {
      arr = parsed;
    } else if (Array.isArray(parsed?.questions)) {
      arr = parsed.questions;
    } else if (parsed?.questionType && parsed?.questionText) {
      arr = [parsed];
    }

    console.error("📝 [CLAUDE PARSED QUESTIONS]:", {
      parsedQuestionsCount: arr.length,
      requestedCount,
    });

    return arr.map((q: any, idx: number) => {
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
        fillintheblank: "fillInTheBlank",
        mcq: "mcq",
        mcqs: "mcqs",
        "multiple choice": "mcq",
        multiple_choice: "mcq",
      };

      let t = (q.questionType || questionType || "mcq")
        .toString()
        .toLowerCase()
        .trim();

      let mappedType: QuestionType =
        (typeMap[t] as QuestionType) || (t as QuestionType);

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

      let answer =
        q.correctAnswer ||
        q.answer ||
        q.correct_answer ||
        q.correctAnswerText ||
        "";

      if (
        mappedType === "trueFalse" &&
        (!answer || answer === "") &&
        Array.isArray(q.options)
      ) {
        if (typeof q.correctAnswerIndex === "number") {
          answer = q.options[q.correctAnswerIndex] || "";
        }
      }

      if (mappedType === "trueFalse") {
        if (typeof answer === "boolean") {
          answer = answer.toString();
        } else if (typeof answer === "string") {
          const lowerAnswer = answer.toLowerCase().trim();
          if (["true", "t", "yes", "y", "1"].includes(lowerAnswer)) {
            answer = "true";
          } else if (["false", "f", "no", "n", "0"].includes(lowerAnswer)) {
            answer = "false";
          }
        }
      }

      return {
        id: `q_${Date.now()}_${idx}`,
        type: mappedType,
        question: q.questionText || q.question || "",
        options: q.options || [],
        answer: answer || "",
        marks: q.marks || 5,
        explanation: q.explanation || q.reason || undefined,
        difficulty: q.difficulty || "medium",
        context: "",
        metadata: {
          confidence: 0.8,
          source: "claude",
        },
      } as GeneratedQuestion;
    });
  }

  private adjustMarksToMatchTotal(
    questions: GeneratedQuestion[],
    targetTotal: number
  ): GeneratedQuestion[] {
    const currentTotal = questions.reduce((sum, q) => sum + (q.marks || 0), 0);

    if (currentTotal === targetTotal) {
      return questions;
    }

    const adjusted = questions.map((q) => ({ ...q }));
    const diff = targetTotal - currentTotal;

    const minMarks: Record<string, number> = {
      mcq: 1,
      trueFalse: 1,
      fillInTheBlank: 1,
      shortAnswer: 1,
      longAnswer: 2,
    };

    if (diff > 0) {
      const ratio = targetTotal / currentTotal;
      let newTotal = 0;
      adjusted.forEach((q) => {
        q.marks = Math.round((q.marks || 1) * ratio);
        newTotal += q.marks;
      });
      const roundingDiff = targetTotal - newTotal;
      if (
        roundingDiff !== 0 &&
        adjusted.length > 0 &&
        adjusted[adjusted.length - 1]
      ) {
        adjusted[adjusted.length - 1].marks =
          (adjusted[adjusted.length - 1].marks || 1) + roundingDiff;
      }
    } else {
      const ratio = targetTotal / currentTotal;
      let newTotal = 0;
      adjusted.forEach((q) => {
        const typeKey = q.type.toString().toLowerCase();
        const min = minMarks[typeKey] || 1;
        const newValue = Math.max(min, Math.round((q.marks || 1) * ratio));
        q.marks = newValue;
        newTotal += newValue;
      });

      if (newTotal > targetTotal) {
        const excess = newTotal - targetTotal;
        let remaining = excess;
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
        const roundingDiff = targetTotal - newTotal;
        if (adjusted.length > 0 && adjusted[adjusted.length - 1]) {
          adjusted[adjusted.length - 1].marks =
            (adjusted[adjusted.length - 1].marks || 1) + roundingDiff;
        }
      }
    }

    adjusted.forEach((q) => {
      const typeKey = q.type.toString().toLowerCase();
      const min = minMarks[typeKey] || 1;
      if ((q.marks || 1) < min) {
        q.marks = min;
      }
    });

    const finalTotal = adjusted.reduce((sum, q) => sum + (q.marks || 0), 0);
    console.log("📊 [DEBUG] adjustMarksToMatchTotal - Final result:", {
      questionCount: adjusted.length,
      finalTotal,
      targetTotal,
      match: finalTotal === targetTotal,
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

export const aiClaudeQuestionService = new AIClaudeQuestionService();
