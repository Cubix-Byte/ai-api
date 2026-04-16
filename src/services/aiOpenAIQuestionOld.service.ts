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
import {
  buildAnalysisPrompt,
  parseAnalysisResponse,
} from "../utils/analysisPromptBuilder";
import { ExamAnalysisReport } from "../types/smartQuestion.types";

const openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });

export class AIOpenAIQuestionService {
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
      // 1) Reuse vector/file context when possible to speed up processing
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

      // if (!existingRun) {
      //   existingRun = await AIQuestionRunModel.findOne(reuseFilter);
      // }

      const hasVector = !!(
        existingRun?.vectorProvider === "openai" &&
        existingRun?.vectorReady &&
        existingRun.vectorStoreId
      );
      const hasContinuity = !!(
        existingRun?.previousResponseId ||
        (existingRun?.openaiFileIds?.length || 0) > 0
      );

      let fileContent: FileContent;
      if (hasVector && hasContinuity) {
        // Fast path: do NOT re-download or re-embed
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
          content: "", // Not needed because we rely on file_search vector
          mimeType,
          fileSize,
        };
      } else {
        // Slow path: avoid full text extraction; just prepare vector store
        yield this.createChunk("metadata", {
          sessionId,
          message: "Preparing data...",
          timestamp: new Date().toISOString(),
        });

        // Lightweight metadata fetch for fileName/mime/size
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
          content: "", // not needed for file_search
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
          console.error(
            "❌ [ERROR] Failed to prepare document:",
            embedError.message
          );
          yield this.createChunk(
            "error",
            `Failed to prepare document: ${embedError.message}`,
            sessionId
          );
          return;
        }
      }

      // 3) Build dynamic prompt and generate (grounding is handled via OpenAI file_search)
      yield this.createChunk("metadata", {
        sessionId,
        message: "Generating questions...",
        timestamp: new Date().toISOString(),
      });

      const startTime = Date.now();

      // Extract requested total marks: prioritize API-provided totalMarks
      // If API provides totalMarks (and it's not null/zero), use it
      // Otherwise, extract from custom prompt
      // If both are null/zero, use default 50
      const requestedPlan = request.customPrompt
        ? extractQuestionPlan(request.customPrompt)
        : { totalMarks: 50, totalQuestions: 0, types: {} };

      // Prioritize API-provided totalMarks over prompt-extracted marks
      // Check request.options.totalMarks first (where controllers put it), then request.totalMarks (top-level)
      // Controllers now pass it in options, so prioritize that
      // Debug: Log the full request structure
      console.error("🔍 [TOTAL MARKS DEBUG - REQUEST STRUCTURE]:", {
        hasRequestOptions: !!request.options,
        requestOptionsType: typeof request.options,
        requestOptionsKeys: request.options ? Object.keys(request.options) : [],
        requestOptionsTotalMarks: request.options?.totalMarks,
        requestTotalMarks: request.totalMarks,
        fullRequestKeys: Object.keys(request),
      });

      const rawTotalMarks = request.options?.totalMarks ?? request.totalMarks;

      // Debug: Log what we received BEFORE conversion
      console.error("🔍 [TOTAL MARKS DEBUG - RAW]:", {
        requestTotalMarks: request.totalMarks,
        requestTotalMarksType: typeof request.totalMarks,
        requestOptions: request.options,
        requestOptionsTotalMarks: request.options?.totalMarks,
        requestOptionsTotalMarksType: typeof request.options?.totalMarks,
        rawTotalMarks,
        rawTotalMarksType: typeof rawTotalMarks,
        rawTotalMarksIsDefined: rawTotalMarks !== undefined,
        rawTotalMarksIsNotNull: rawTotalMarks !== null,
      });

      // Convert to number if it's a string (from JSON parsing)
      // Allow 0 as a valid value (some exams might have 0 marks)
      const apiTotalMarks =
        rawTotalMarks !== undefined && rawTotalMarks !== null
          ? typeof rawTotalMarks === "string"
            ? parseInt(rawTotalMarks, 10)
            : Number(rawTotalMarks)
          : null;

      // Debug: Log what we received AFTER conversion
      console.error("🔍 [TOTAL MARKS DEBUG - CONVERTED]:", {
        apiTotalMarks,
        apiTotalMarksType: typeof apiTotalMarks,
        apiTotalMarksIsNull: apiTotalMarks === null,
        apiTotalMarksIsNaN: isNaN(apiTotalMarks as number),
        apiTotalMarksIsValid:
          apiTotalMarks !== null && !isNaN(apiTotalMarks as number),
        requestedPlanTotalMarks: requestedPlan.totalMarks,
      });

      // Use API value if it's a valid number (including 0), otherwise fall back
      const requestedTotalMarks =
        apiTotalMarks !== null && !isNaN(apiTotalMarks as number)
          ? apiTotalMarks
          : requestedPlan.totalMarks && requestedPlan.totalMarks > 0
          ? requestedPlan.totalMarks
          : 50; // Default fallback

      // Additional debug: Log the final value
      console.error("🔍 [TOTAL MARKS FINAL]:", {
        requestedTotalMarks,
        apiTotalMarks,
        requestedPlanTotalMarks: requestedPlan.totalMarks,
        source:
          apiTotalMarks !== null && !isNaN(apiTotalMarks as number)
            ? "API"
            : requestedPlan.totalMarks && requestedPlan.totalMarks > 0
            ? "Prompt"
            : "Default (50)",
      });

      console.error("✅ [TOTAL MARKS SELECTED]:", {
        requestedTotalMarks,
        source:
          apiTotalMarks !== null && !isNaN(apiTotalMarks as number)
            ? "API (request.totalMarks)"
            : requestedPlan.totalMarks && requestedPlan.totalMarks > 0
            ? "Prompt (extracted)"
            : "Default (50)",
      });

      const requestedTotalQuestions = requestedPlan.totalQuestions || 0;

      // Model selection logic:
      // Always use threshold-based selection (overrides OPENAI_MODEL env var)
      // If questionCount >= threshold (40) → use gpt-5-mini
      // If questionCount < threshold (40) → always use gpt-4o-mini (faster, cheaper)
      // If gpt-4o-mini doesn't achieve target, fallback to gpt-5-mini
      const questionCountThreshold =
        this.config.modelSelection?.questionCountThreshold || 40;

      // Always use threshold-based selection (ignore OPENAI_MODEL for question generation)
      const shouldUseGpt5Mini =
        requestedTotalQuestions >= questionCountThreshold;
      let selectedModel = shouldUseGpt5Mini ? "gpt-5-nano" : "gpt-4o-mini";

      console.error("🤖 [MODEL SELECTION]:", {
        requestedTotalQuestions,
        threshold: questionCountThreshold,
        selectedModel,
        reason: shouldUseGpt5Mini
          ? `Question count >= ${questionCountThreshold}, using gpt-5-nano`
          : `Question count < ${questionCountThreshold}, using gpt-4o-mini (always)`,
      });

      // Pass the extracted plan to ensure OpenAI uses the adjusted counts
      // OpenAI's Responses API with previous_response_id will automatically handle
      // "add" and "modify" requests through conversation context
      const primaryType: QuestionType =
        Array.isArray(request.questionType) && request.questionType.length > 0
          ? (request.questionType[0] as QuestionType)
          : ("mcq" as QuestionType);

      // Check conversation history BEFORE calling OpenAI so we can enhance prompt
      let previousTotal = 0;
      let hasConversationHistory = false;
      const filter = request.examId
        ? { examId: request.examId }
        : { storageFileId: request.fileId };

      try {
        let run = await AIQuestionRunModel.findOne(filter);
        if (!run && request.fileId) {
          run = await AIQuestionRunModel.findOne({
            storageFileId: request.fileId,
            previousResponseId: { $exists: true, $ne: null },
            lastGeneratedQuestions: { $exists: true, $ne: [] },
          });
        }
        if (
          run?.previousResponseId &&
          run?.lastGeneratedQuestions &&
          Array.isArray(run.lastGeneratedQuestions)
        ) {
          previousTotal = run.lastGeneratedQuestions.length;
          hasConversationHistory = true;
        }
      } catch (error: any) {
        // Silent fail - will treat as new conversation
      }

      // Debug: Log before passing to generateWithOpenAI
      console.error("🔍 [API TOTAL MARKS FLOW]:", {
        step: "generateSmartQuestions - Before calling generateWithOpenAI",
        requestedTotalMarks,
        requestedTotalMarksType: typeof requestedTotalMarks,
        requestOptions: request.options,
        requestOptionsTotalMarks: request.options?.totalMarks,
        willPassTotalMarks: requestedTotalMarks,
      });

      // First attempt with selected model
      let questionsResult = await this.generateWithOpenAI(
        "",
        primaryType,
        request.customPrompt,
        {
          ...(request.options || {}),
          fileId: request.fileId,
          fileName: fileContent.fileName,
          examId: request.examId,
          previousTotal, // Pass previous total so prompt can be enhanced
          hasConversationHistory, // Pass flag so prompt knows to add, not replace
          model: selectedModel, // Pass selected model
          questionCount: requestedTotalQuestions, // Pass question count for validation
          totalMarks: requestedTotalMarks, // Pass total marks for prompt builder (overrides options.totalMarks if different)
          // subjectName and difficulty are already in options from spread above
        }
      );

      let questions = questionsResult.questions;
      let lastResponseId = questionsResult.responseId;

      // Retry logic: If gpt-4o-mini doesn't achieve target, retry once with more explicit prompt
      if (
        selectedModel === "gpt-4o-mini" && // Started with gpt-4o-mini
        requestedTotalQuestions > 0 && // Target count specified
        questions.length < requestedTotalQuestions // Didn't achieve target
      ) {
        const missingCount = requestedTotalQuestions - questions.length;
        console.error(
          `⚠️ [RETRY] gpt-4o-mini generated ${questions.length} questions, target was ${requestedTotalQuestions}. Missing ${missingCount} question(s). Retrying with enhanced prompt...`
        );

        // Retry with gpt-4o-mini with enhanced prompt
        const enhancedPrompt = `${
          request.customPrompt || ""
        }\n\n⚠️ CRITICAL: You generated ${
          questions.length
        } questions but need EXACTLY ${requestedTotalQuestions} questions. You are missing ${missingCount} question(s). Generate the missing ${missingCount} question(s) now.`;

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
            model: "gpt-4o-mini", // Retry with same model first
            questionCount: requestedTotalQuestions,
            previousResponseId: lastResponseId, // Use previous responseId for continuity
            totalMarks: requestedTotalMarks, // Pass total marks for prompt builder
            // subjectName and difficulty are already in options from spread above
          }
        );

        // Handle new questions from retry
        // OpenAI might return all questions via conversation history (existing + new)
        // or just the missing ones. Check which case we have.
        const newQuestions = questionsResult.questions || [];

        if (newQuestions.length >= requestedTotalQuestions) {
          // OpenAI returned the full set via conversation history
          questions = newQuestions;
          console.error(
            `✅ [RETRY] OpenAI returned full set via conversation history: ${questions.length} questions`
          );
        } else {
          // OpenAI returned only new questions, merge with existing
          const existingQuestionTexts = new Set(
            questions.map((q) => q.question?.toLowerCase().trim())
          );

          // Filter out duplicates and add only new questions
          const uniqueNewQuestions = newQuestions.filter(
            (q) => !existingQuestionTexts.has(q.question?.toLowerCase().trim())
          );

          questions = [...questions, ...uniqueNewQuestions];
          console.error(
            `✅ [RETRY] Merged new questions: ${questions.length} total (added ${uniqueNewQuestions.length} new)`
          );
        }

        lastResponseId = questionsResult.responseId;

        // If still not enough after retry, fallback to gpt-5-mini
        if (questions.length < requestedTotalQuestions) {
          console.error(
            `⚠️ [FALLBACK] gpt-4o-mini still generated ${questions.length} questions after retry, target was ${requestedTotalQuestions}. Retrying with gpt-5-mini...`
          );

          // Retry with gpt-5-mini
          questionsResult = await this.generateWithOpenAI(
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
              model: "gpt-5-mini", // Switch to gpt-5-mini
              questionCount: requestedTotalQuestions,
              previousResponseId: lastResponseId, // Use previous responseId for continuity
              totalMarks: requestedTotalMarks, // Pass total marks for prompt builder
              // subjectName and difficulty are already in options from spread above
            }
          );

          questions = questionsResult.questions;
          lastResponseId = questionsResult.responseId;

          console.error(
            `✅ [FALLBACK] gpt-5-nano generated ${questions.length} questions`
          );
        }
      }

      // Check if questions were generated
      if (!questions || questions.length === 0) {
        console.error("❌ [ERROR] No questions generated from OpenAI");
        yield this.createChunk(
          "error",
          "No questions were generated. Please try again.",
          sessionId
        );
        return;
      }

      // Adjust marks to match requested total
      const adjustedQuestions = this.adjustMarksToMatchTotal(
        questions,
        requestedTotalMarks
      );

      // Use conversation history values we already checked before OpenAI call
      // OpenAI handles everything via conversation history (previous_response_id)
      // If we have conversation history, OpenAI will handle add/modify/replace via context
      // Don't clear existing questions when there's conversation history
      // (filter is already defined above)

      yield this.createChunk(
        "metadata",
        {
          action: hasConversationHistory ? "modified" : "generated", // OpenAI will handle add/modify naturally
          clear: !hasConversationHistory, // Don't clear if we have conversation history
        },
        sessionId
      );

      // Ensure subjective answers exist: if empty, backfill from explanation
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

      // Stream questions returned by OpenAI (it already includes existing + modified/added via conversation history)
      for (const q of ensuredQuestions) {
        yield this.createChunk("question", q, sessionId);
      }

      // Calculate questionsAdded for metadata (if we have conversation history)
      let questionsAdded: number | undefined = undefined;
      if (hasConversationHistory && previousTotal > 0) {
        questionsAdded = Math.max(0, adjustedQuestions.length - previousTotal);
      }

      // Save conversation history and questions
      // OpenAI already returns all questions (existing + modified/added) via conversation history
      try {
        // Initialize with provided chat history if sent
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

        // Always save - use the same filter as generateWithOpenAI to ensure consistency
        // Save both lastGeneratedQuestions AND previousResponseId together to avoid race conditions
        await AIQuestionRunModel.updateOne(
          filter,
          {
            $set: {
              storageFileId: request.fileId, // Always save storageFileId separately
              ...(request.examId ? { examId: request.examId } : {}), // Save examId if provided
              lastGeneratedQuestions: questionsToStore, // Save final question set
              ...(lastResponseId ? { previousResponseId: lastResponseId } : {}), // Save responseId if available
            },
            $push: {
              conversationHistory: { $each: conversationHistory },
            },
          },
          { upsert: true } // Create if doesn't exist
        );

        console.error("✅ [SAVE QUESTIONS] Saved final question set:", {
          examId: request.examId,
          fileId: request.fileId,
          questionCount: questionsToStore.length,
          responseId: lastResponseId,
        });
      } catch (saveError: any) {
        console.error(
          "❌ [ERROR] Failed to save conversation history:",
          saveError.message
        );
      }

      // Yield completion metadata with correct totals depending on response
      // OpenAI returns ALL questions (existing + modified/added) via conversation history
      let actionType: "generated" | "added" | "modified" = "generated";
      let totalQuestionsForMeta = adjustedQuestions.length;
      let questionsAddedMeta: number | undefined = undefined;
      let previousTotalMeta: number | undefined = undefined;

      if (hasConversationHistory && previousTotal > 0) {
        // OpenAI returned all questions (existing + new/modified) via conversation history
        actionType = "modified"; // Generic "modified" covers add/modify/replace
        totalQuestionsForMeta = adjustedQuestions.length; // OpenAI already merged them
        questionsAddedMeta = questionsAdded; // Already calculated above
        previousTotalMeta = previousTotal;
      }

      const metadata: QuestionMetadata = {
        totalQuestions: totalQuestionsForMeta,
        questionTypes: this.countByType(adjustedQuestions),
        difficulty: this.countByDifficulty(adjustedQuestions),
        processingTime: Date.now() - startTime,
        fileInfo: {
          fileName: fileContent.fileName,
          fileSize: fileContent.fileSize,
          mimeType: fileContent.mimeType,
        },
        action: actionType,
        questionsAdded: questionsAddedMeta,
        previousTotal: previousTotalMeta,
      };

      // Log final questions JSON for debugging
      console.error(
        "📋 [FINAL QUESTIONS JSON]:",
        JSON.stringify(
          {
            totalQuestions: ensuredQuestions.length,
            questions: ensuredQuestions.map((q, idx) => ({
              index: idx + 1,
              type: q.type,
              question: q.question,
              marks: q.marks,
              difficulty: q.difficulty,
              answer: q.answer,
              options: q.options,
              explanation: q.explanation,
            })),
            metadata: {
              action: actionType,
              totalQuestions: totalQuestionsForMeta,
              questionsAdded: questionsAddedMeta,
              previousTotal: previousTotalMeta,
            },
          },
          null,
          2
        )
      );

      yield this.createChunk("complete", metadata, sessionId);
    } catch (error: any) {
      yield this.createChunk(
        "error",
        error.message || "Unknown error",
        sessionId
      );
    }
  }

  /**
   * Analyze exam difficulty and provide recommendations
   */
  async *analyzeExamDifficulty(
    request: SmartQuestionRequest
  ): AsyncGenerator<StreamingQuestionChunk, void, unknown> {
    console.error("🔍 [ANALYSIS] Starting exam difficulty analysis");
    console.error("📥 [ANALYSIS INPUT]:", JSON.stringify(request, null, 2));

    const sessionId = `analysis_${Date.now()}_${Math.random()
      .toString(36)
      .substr(2, 9)}`;

    try {
      // Validate input
      if (
        !request.existingQuestions ||
        request.existingQuestions.length === 0
      ) {
        throw new Error("existingQuestions array is required for analysis");
      }

      yield this.createChunk("metadata", {
        sessionId,
        message: request.applyRecommendations
          ? "Applying recommendations and regenerating questions..."
          : "Analyzing exam difficulty...",
        timestamp: new Date().toISOString(),
      });

      // Get vector store context for the file
      const writeFilter = request.examId
        ? { examId: request.examId }
        : { storageFileId: request.fileId };

      let existingRun = await AIQuestionRunModel.findOne(writeFilter);

      // If no ready vector store for this examId, try to reuse by storageFileId
      if (!existingRun?.vectorStoreId || !existingRun?.vectorReady) {
        console.error(
          "⚠️ [ANALYSIS] No ready vector for examId, checking reuse by storageFileId..."
        );
        const reuseCandidate = await AIQuestionRunModel.findOne({
          storageFileId: request.fileId,
          vectorProvider: "openai",
          vectorReady: true,
          vectorStoreId: { $exists: true, $ne: null },
        });

        if (reuseCandidate) {
          console.error("🔁 [ANALYSIS] Reusing vector store from another run", {
            vectorStoreId: reuseCandidate.vectorStoreId,
            sourceExamId: reuseCandidate.examId || null,
          });
          // Use a lightweight local object for downstream usage
          existingRun = {
            ...reuseCandidate.toObject(),
          } as any;
        }
      }

      if (!existingRun?.vectorStoreId || !existingRun?.vectorReady) {
        throw new Error(
          "Vector store not ready. Please generate questions first to prepare the document."
        );
      }

      console.error("✅ [ANALYSIS] Found vector store:", {
        vectorStoreId: existingRun.vectorStoreId,
        fileId: request.fileId,
        examId: request.examId,
      });

      // Build analysis prompt
      const gradeLevel = request.options?.language || undefined; // You can add gradeLevel to options
      const examDuration = request.options?.examDuration || 45; // Get from options or default to 45 minutes

      const analysisPrompt = buildAnalysisPrompt(
        request.existingQuestions,
        "", // Document context is accessed via file_search
        gradeLevel,
        examDuration,
        request.applyRecommendations
      );

      console.error(
        "📝 [ANALYSIS] Prompt built, length:",
        analysisPrompt.length
      );

      // Call OpenAI with file_search tool
      const userInput = [
        {
          role: "user" as const,
          content: [
            {
              type: "input_text" as const,
              text: analysisPrompt,
            },
          ],
        },
      ];

      const tools = [
        {
          type: "file_search" as const,
          vector_store_ids: [existingRun.vectorStoreId],
        },
      ];

      console.error("📤 [ANALYSIS] Calling OpenAI...");
      const modelToUse = this.config.openai.model || "gpt-4o";
      const instructions = request.applyRecommendations
        ? "You are regenerating exam questions based on previous recommendations. Return ONLY valid JSON with the new questions array and changes applied."
        : "You are analyzing exam difficulty. Return ONLY valid JSON with the analysis report.";

      // Calculate safe max_output_tokens for analysis
      const requestedMaxTokens =
        this.config.openai.maxCompletionTokens ||
        this.config.openai.maxTokens ||
        4192;

      const safeMaxOutputTokens = this.calculateSafeMaxOutputTokens(
        modelToUse,
        instructions,
        userInput,
        requestedMaxTokens
      );

      const response = await openai.responses.create({
        model: modelToUse,
        input: userInput as any,
        instructions,
        tools: tools as any,
        temperature: this.config.openai.temperature ?? 0.3,
        //  previous_response_id: existingRun.previousResponseId,
        max_output_tokens: safeMaxOutputTokens,
      } as any);

      console.error("📥 [ANALYSIS] Response received:", {
        responseId: (response as any).id,
        status: (response as any).status,
      });

      // Extract content from response
      const output = (response as any).output;
      if (!output || !Array.isArray(output)) {
        throw new Error("Invalid response structure from OpenAI");
      }

      // Find message content
      const messageItem = output.find((item: any) => item.type === "message");
      if (!messageItem || !messageItem.content) {
        throw new Error("No message content in OpenAI response");
      }

      const content = messageItem.content;
      let responseText = "";

      if (Array.isArray(content) && content.length > 0) {
        responseText = content[0].text || "";
      } else if (typeof content === "string") {
        responseText = content;
      }

      console.error("📄 [ANALYSIS] Response text length:", responseText.length);
      console.error(
        "📄 [ANALYSIS] Response preview:",
        responseText.substring(0, 200)
      );

      if (request.applyRecommendations) {
        // Parse as regenerated questions
        try {
          let cleaned = responseText.trim();
          if (cleaned.startsWith("```json")) {
            cleaned = cleaned.replace(/^```json\s*/, "").replace(/```\s*$/, "");
          } else if (cleaned.startsWith("```")) {
            cleaned = cleaned.replace(/^```\s*/, "").replace(/```\s*$/, "");
          }

          const jsonStart = cleaned.indexOf("{");
          const jsonEnd = cleaned.lastIndexOf("}");
          if (jsonStart !== -1 && jsonEnd !== -1) {
            cleaned = cleaned.substring(jsonStart, jsonEnd + 1);
          }

          const parsed = JSON.parse(cleaned);

          if (!parsed.questions || !Array.isArray(parsed.questions)) {
            throw new Error("No questions array in response");
          }

          console.error("✅ [ANALYSIS] Parsed regenerated questions:", {
            count: parsed.questions.length,
            changesApplied: parsed.changesApplied?.length || 0,
          });

          // Map questions to standard format
          const mappedQuestions: GeneratedQuestion[] = parsed.questions.map(
            (q: any, idx: number) => {
              // Map question type string to QuestionType enum
              let questionType: QuestionType = QuestionType.MCQ;
              const typeStr = (q.questionType || "").toLowerCase();
              if (typeStr.includes("mcq") || typeStr.includes("multiple")) {
                questionType = QuestionType.MCQ;
              } else if (
                typeStr.includes("true") ||
                typeStr.includes("false")
              ) {
                questionType = QuestionType.TRUE_FALSE;
              } else if (
                typeStr.includes("fill") ||
                typeStr.includes("blank")
              ) {
                questionType = QuestionType.FILL_IN_THE_BLANK;
              } else if (typeStr.includes("short")) {
                questionType = QuestionType.SHORT_ANSWER;
              } else if (typeStr.includes("long")) {
                questionType = QuestionType.LONG_ANSWER;
              }

              return {
                id: `q_${Date.now()}_${idx}`,
                type: questionType,
                question: q.questionText,
                options: q.options || [],
                answer: q.correctAnswer || q.answer,
                marks: q.marks || 1,
                explanation: q.explanation || "",
                difficulty: q.difficulty || "medium",
                context: "",
                metadata: {
                  confidence: 0.3,
                  source: "openai_regenerated",
                },
              };
            }
          );

          // Yield each question
          for (const question of mappedQuestions) {
            yield this.createChunk("question", question, sessionId);
          }

          // Yield completion with analysis info
          yield this.createChunk(
            "complete",
            {
              totalQuestions: mappedQuestions.length,
              action: "regenerated",
              changesApplied: parsed.changesApplied || [],
              newDifficultyBreakdown: parsed.newDifficultyBreakdown,
            } as any,
            sessionId
          );
        } catch (parseError: any) {
          console.error(
            "❌ [ANALYSIS] Failed to parse regenerated questions:",
            {
              error: parseError.message,
            }
          );
          throw new Error(
            `Failed to parse regenerated questions: ${parseError.message}`
          );
        }
      } else {
        // Parse as analysis report
        const analysisReport = parseAnalysisResponse(responseText);

        if (!analysisReport) {
          throw new Error(
            "Failed to parse analysis report from OpenAI response"
          );
        }

        console.error("✅ [ANALYSIS] Analysis complete:", {
          overallDifficulty: analysisReport.overallDifficulty,
          recommendationsCount: (analysisReport.recommendations || []).length,
          questionsAnalyzed: (analysisReport.questionAnalysis || []).length,
        });

        // Yield analysis report (cast to 'metadata' type for compatibility)
        yield {
          type: "analysis" as any,
          data: analysisReport,
          sessionId,
          timestamp: new Date().toISOString(),
        };

        // Yield completion
        yield this.createChunk(
          "complete",
          {
            message: "Analysis complete",
            analysisId: sessionId,
          } as any,
          sessionId
        );
      }
    } catch (error: any) {
      console.error("❌ [ANALYSIS] Error:", error);
      yield this.createChunk(
        "error",
        error.message || "Analysis failed",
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

    console.error(
      "🔍 [ENSURE EMBEDDINGS] Write filter:",
      JSON.stringify(writeFilter)
    );
    console.error(
      "🔍 [ENSURE EMBEDDINGS] Reuse filter:",
      JSON.stringify(reuseFilter)
    );

    // First check for exact match (same examId or storageFileId)
    let existing = await AIQuestionRunModel.findOne(writeFilter);

    // If no exact match but examId is provided, check for vector reuse from other exams
    if (!existing && examId) {
      existing = await AIQuestionRunModel.findOne(reuseFilter);
      console.error(
        "🔍 [ENSURE EMBEDDINGS] No exact match, checking for vector reuse:",
        {
          foundForReuse: !!existing,
          reuseFromExamId: existing?.examId,
        }
      );
    }

    console.error("🔍 [ENSURE EMBEDDINGS] Existing run:", {
      found: !!existing,
      vectorProvider: existing?.vectorProvider,
      vectorReady: existing?.vectorReady,
      hasVectorStoreId: !!existing?.vectorStoreId,
      matchType: existing?.examId === examId ? "exact" : "vectorReuse",
    });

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
        console.error(
          "🆕 [ENSURE EMBEDDINGS] Creating new record for new examId with reused vector"
        );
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
        console.error(
          "✅ [ENSURE EMBEDDINGS] New record created with reused vector"
        );
      } else {
        console.error("✅ [ENSURE EMBEDDINGS] Exact match found, skipping");
      }
      return;
    }

    // Download raw file buffer to upload to OpenAI
    console.error(
      "📥 [ENSURE EMBEDDINGS] Downloading file from storage API..."
    );
    const fileBuffer = await storageApiService.downloadFileContent(fileId);
    console.error(
      "✅ [ENSURE EMBEDDINGS] File downloaded, size:",
      fileBuffer.length
    );
    const fileName = fileContent.fileName;

    let vectorStoreId = existing?.vectorStoreId || "";
    let openaiFileIds: string[] = existing?.openaiFileIds || [];
    // No local cache: verify existing vector store if present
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
      console.error("✅ [ENSURE EMBEDDINGS] Temp file written:", tempPath);

      try {
        console.error("📤 [ENSURE EMBEDDINGS] Uploading to OpenAI...");
        const uploadedFile = await openai.files.create({
          file: fs.createReadStream(tempPath) as any,
          purpose: "assistants",
        });
        openaiFileIds = [uploadedFile.id];
        console.error("✅ [ENSURE EMBEDDINGS] File uploaded:", uploadedFile.id);

        // Wait for file to process
        console.error(
          "⏳ [ENSURE EMBEDDINGS] Waiting for file to be processed..."
        );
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
          console.error(
            `⏳ [ENSURE EMBEDDINGS] File status: ${fileStatus} (${attempts}/${maxAttempts})`
          );
        }
        if (fileStatus === "error")
          throw new Error("OpenAI file processing failed");

        console.error("✅ [ENSURE EMBEDDINGS] File processed successfully");

        // Create vector store
        console.error("📤 [ENSURE EMBEDDINGS] Creating vector store...");
        const vectorStore = await openai.vectorStores.create({
          name: `Quiz KB: ${fileName}`,
          file_ids: openaiFileIds,
        });

        vectorStoreId = vectorStore.id;
        console.error(
          "✅ [ENSURE EMBEDDINGS] Vector store created:",
          vectorStoreId
        );

        // Wait for vector store to be ready (best-effort)
        console.error(
          "⏳ [ENSURE EMBEDDINGS] Waiting for vector store to be ready..."
        );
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
          console.error(
            `⏳ [ENSURE EMBEDDINGS] Vector store status: ${vsStatus} (${vsAttempts}/${maxVS})`
          );
        }
        console.error(
          "✅ [ENSURE EMBEDDINGS] Vector store ready, status:",
          vsStatus
        );

        // No local cache write (MongoDB persists IDs)
      } finally {
        try {
          if (fs.existsSync(tempPath)) {
            fs.unlinkSync(tempPath);
            console.error("🗑️ [ENSURE EMBEDDINGS] Temp file cleaned up");
          }
        } catch (cleanupError) {
          console.error(
            "⚠️ [ENSURE EMBEDDINGS] Cleanup warning:",
            cleanupError
          );
        }
      }
    } else {
      console.error(
        "✅ [ENSURE EMBEDDINGS] Reusing existing vector store:",
        vectorStoreId
      );
    }

    console.error("💾 [ENSURE EMBEDDINGS] Saving to MongoDB...");
    console.error(
      "💾 [ENSURE EMBEDDINGS] Write filter:",
      JSON.stringify(writeFilter)
    );
    console.error("💾 [ENSURE EMBEDDINGS] Data:", {
      storageFileId: fileId,
      examId: examId || "none",
      vectorStoreId,
      openaiFileIds,
      vectorReady: true,
    });

    try {
      const updateResult = await AIQuestionRunModel.updateOne(
        writeFilter,
        {
          $set: {
            storageFileId: fileId, // Always save storageFileId separately
            ...(examId ? { examId } : {}), // Save examId if provided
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

      console.error("✅ [ENSURE EMBEDDINGS] MongoDB update result:", {
        matched: updateResult.matchedCount,
        modified: updateResult.modifiedCount,
        upserted: updateResult.upsertedCount,
      });

      // Handle E11000 duplicate key error (legacy unique index on storageFileId)
      if (
        updateResult.matchedCount === 0 &&
        updateResult.modifiedCount === 0 &&
        updateResult.upsertedCount === 0
      ) {
        console.error(
          "⚠️ [ENSURE EMBEDDINGS] No documents matched or modified, checking for duplicates..."
        );
      }
    } catch (saveError: any) {
      if (saveError.code === 11000) {
        console.error(
          "⚠️ [ENSURE EMBEDDINGS] Duplicate key error, retrying with storageFileId only..."
        );
        const retryResult = await AIQuestionRunModel.updateOne(
          { storageFileId: fileId },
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
        console.error("✅ [ENSURE EMBEDDINGS] Retry successful:", {
          matched: retryResult.matchedCount,
          modified: retryResult.modifiedCount,
          upserted: retryResult.upsertedCount,
        });
      } else {
        console.error(
          "❌ [ENSURE EMBEDDINGS] MongoDB save failed:",
          saveError.message
        );
        throw saveError;
      }
    }

    console.error("✅ [ENSURE EMBEDDINGS] Complete!");
  }

  private async generateWithOpenAI(
    context: string,
    questionType: QuestionType,
    customPrompt?: string,
    options?: any
  ): Promise<{ questions: GeneratedQuestion[]; responseId?: string }> {
    // Model selection: prioritize model from options, then config, then default
    // Supports both gpt-5-mini and gpt-4o-mini with Responses API
    const modelToUse =
      (options as any)?.model || this.config.openai.model || "gpt-4o-mini";

    console.error("🤖 [GENERATE MODEL]:", {
      modelFromOptions: (options as any)?.model,
      modelFromConfig: this.config.openai.model,
      selectedModel: modelToUse,
      questionCount: (options as any)?.questionCount || 0,
    });
    let content: string = "";
    //
    // Attach file_search with stored vector store when available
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

      console.error(
        "🔍 [GENERATE] Filter for vector/context:",
        JSON.stringify(filter)
      );
      let run = await AIQuestionRunModel.findOne(filter);
      if (run && run.vectorProvider !== "openai") {
        console.error(
          "⚠️ [GENERATE] Ignoring non-openai provider for this run:",
          run.vectorProvider
        );
        run = null as any;
      }

      console.error("🔍 [GENERATE] Found run:", !!run);
      if (run) {
        console.error("🔍 [GENERATE] Run details:", {
          _id: run._id,
          examId: run.examId,
          storageFileId: run.storageFileId,
          vectorStoreId: run.vectorStoreId,
          vectorReady: run.vectorReady,
          vectorProvider: run.vectorProvider,
          previousResponseId: run.previousResponseId,
          openaiFileIds: run.openaiFileIds,
          hasConversationHistory: !!run.conversationHistory?.length,
          conversationHistoryLength: run.conversationHistory?.length || 0,
          hasLastQuestions: !!run.lastGeneratedQuestions?.length,
          lastQuestionsCount: run.lastGeneratedQuestions?.length || 0,
        });
      }

      if (run?.vectorStoreId && run.vectorReady) {
        vectorStoreId = run.vectorStoreId;
        tools = [
          { type: "file_search", vector_store_ids: [run.vectorStoreId] },
        ];
        console.error("✅ [DEBUG] File search tool configured:", {
          vectorStoreId: run.vectorStoreId,
          vectorReady: run.vectorReady,
        });
      } else {
        console.error("⚠️ [WARNING] Vector store not available:", {
          hasRun: !!run,
          vectorProvider: run?.vectorProvider,
          vectorStoreId: run?.vectorStoreId,
          vectorReady: run?.vectorReady,
        });
        // Fallback: attempt reuse by storageFileId if not already using it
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
          console.error("🔁 [DEBUG] Reused vector store for tools:", {
            vectorStoreId: reuseCandidate.vectorStoreId,
            sourceExamId: reuseCandidate.examId || null,
          });
        }
      }
      // Prioritize previousResponseId from options (for fallback scenarios), then database
      if ((options as any)?.previousResponseId) {
        previousResponseId = (options as any).previousResponseId;
        console.error(
          "✅ [DEBUG] Using previousResponseId from options:",
          previousResponseId
        );
      } else if (run?.previousResponseId) {
        previousResponseId = run.previousResponseId;
        console.error(
          "✅ [DEBUG] Using previousResponseId from database:",
          previousResponseId
        );
      } else {
        console.error("⚠️ [WARNING] No previousResponseId found");
      }
      if (run?.openaiFileIds) {
        openaiFileIds = run.openaiFileIds;
        console.error("✅ [DEBUG] Using openaiFileIds:", openaiFileIds);
      } else {
        console.error("⚠️ [WARNING] No openaiFileIds found");
      }

      // Store last questions count and data for context
      if (
        run?.lastGeneratedQuestions &&
        run.lastGeneratedQuestions.length > 0
      ) {
        lastQuestions = run.lastGeneratedQuestions;
        lastQuestionsCount = lastQuestions.length;
        console.error("✅ [DEBUG] Found previous questions:", {
          count: lastQuestionsCount,
          types: lastQuestions.map((q: any) => q.questionType),
        });
      }
    } catch (error: any) {
      console.error("❌ [ERROR] Failed to get vector store:", error);
    }

    const fileName = (options || {}).fileName || "Document";

    // Use passed previousTotal if available (from outer function), otherwise use lastQuestionsCount
    const previousQuestionsCount =
      (options as any)?.previousTotal || lastQuestionsCount;
    const hasConvHistory =
      (options as any)?.hasConversationHistory ||
      (previousResponseId && lastQuestionsCount > 0);

    // Enhance prompt when we have conversation history to explicitly tell OpenAI to ADD/MODIFY
    // OpenAI needs explicit instruction when conversation history exists
    let promptToUse = customPrompt || "Generate questions now.";

    // Check if prompt suggests operations that require existing questions
    const promptLower = (customPrompt || "").toLowerCase();
    const suggestsAdd =
      promptLower.includes("add") ||
      promptLower.includes("more") ||
      promptLower.includes("additional") ||
      promptLower.includes("append");

    const suggestsRemove =
      promptLower.includes("remove") || promptLower.includes("delete");

    const suggestsModify =
      promptLower.includes("modify") ||
      promptLower.includes("change") ||
      promptLower.includes("update") ||
      promptLower.includes("edit") ||
      promptLower.includes("replace");

    const suggestsRephrase =
      promptLower.includes("rephrase") || promptLower.includes("reword");

    const suggestsConvert =
      promptLower.includes("convert") || promptLower.includes("transform");

    // Validate: These operations require existing questions
    const requiresExistingQuestions =
      suggestsAdd ||
      suggestsRemove ||
      suggestsModify ||
      suggestsRephrase ||
      suggestsConvert;

    // Check if we have existing questions (either from conversation history or from database)
    const hasExistingQuestions = previousQuestionsCount > 0;

    if (requiresExistingQuestions && !hasExistingQuestions) {
      const operationName = suggestsAdd
        ? "add"
        : suggestsRemove
        ? "remove"
        : suggestsModify
        ? "modify/update/change"
        : suggestsRephrase
        ? "rephrase"
        : "convert";

      const errorMessage = `No questions found. Please generate questions first before attempting to ${operationName} questions.`;

      console.error("❌ [VALIDATION ERROR]:", {
        operation: operationName,
        previousQuestionsCount,
        hasConvHistory,
        errorMessage,
      });

      // Throw error that will be caught and streamed to client
      throw new Error(errorMessage);
    }

    if (hasConvHistory && previousQuestionsCount > 0) {
      if (suggestsAdd) {
        promptToUse = `IMPORTANT: You have ${previousQuestionsCount} existing questions in our conversation history. 
The user wants to ADD more questions to the existing set. 
Please return ALL questions: the existing ${previousQuestionsCount} questions PLUS the new ones requested.
User request: ${customPrompt}`;
        console.error("🔍 [ADD] Enhanced prompt for add request:", {
          originalPrompt: customPrompt,
          previousQuestionsCount,
          enhancedPrompt: promptToUse.substring(0, 200),
        });
      } else if (suggestsRemove) {
        // Extract question number to remove
        const removeMatch = customPrompt
          ?.toLowerCase()
          .match(/(?:remove|delete)\s+(?:question\s+)?(?:number\s+)?(\d+)/i);
        const questionNumberToRemove = removeMatch
          ? parseInt(removeMatch[1], 10)
          : null;
        const expectedRemaining = questionNumberToRemove
          ? previousQuestionsCount - 1
          : previousQuestionsCount;

        promptToUse = `CRITICAL: You have ${previousQuestionsCount} existing questions in our conversation history. 
The user wants to REMOVE question ${
          questionNumberToRemove || "specified"
        } from the existing set.
You MUST return EXACTLY ${expectedRemaining} questions: ALL existing questions EXCEPT question ${
          questionNumberToRemove || "the one to remove"
        }.
Do NOT regenerate or create new questions. Simply return the ${previousQuestionsCount} existing questions MINUS the one to remove = ${expectedRemaining} questions.
Keep all other questions exactly as they are, just remove question ${
          questionNumberToRemove || "specified"
        }.
User request: ${customPrompt}`;
        console.error("🔍 [REMOVE] Enhanced prompt for remove request:", {
          originalPrompt: customPrompt,
          previousQuestionsCount,
          questionNumberToRemove,
          expectedRemaining,
        });
      } else if (suggestsModify || suggestsRephrase || suggestsConvert) {
        // Extract question number to modify/rephrase/convert
        const modifyMatch = customPrompt
          ?.toLowerCase()
          .match(
            /(?:modify|change|update|edit|replace|rephrase|reword|convert|transform)\s+(?:question\s+)?(?:number\s+)?(\d+)/i
          );
        const questionNumberToModify = modifyMatch
          ? parseInt(modifyMatch[1], 10)
          : null;

        // Validate question number
        if (
          questionNumberToModify &&
          (questionNumberToModify < 1 ||
            questionNumberToModify > previousQuestionsCount)
        ) {
          console.error("⚠️ [WARNING] Invalid question number for modify:", {
            questionNumberToModify,
            previousQuestionsCount,
          });
        }

        const operationType = suggestsRephrase
          ? "REPHRASE"
          : suggestsConvert
          ? "CONVERT"
          : "MODIFY";

        promptToUse = `CRITICAL: You have ${previousQuestionsCount} existing questions in our conversation history. 
The user wants to ${operationType} question ${
          questionNumberToModify || "specified"
        } from the existing set.
You MUST return ALL ${previousQuestionsCount} questions: Keep all questions EXCEPT question ${
          questionNumberToModify || "specified"
        } exactly as they are.
ONLY ${operationType.toLowerCase()} question ${
          questionNumberToModify || "specified"
        } according to the user's request.
User request: ${customPrompt}`;
        console.error(
          `🔍 [${operationType}] Enhanced prompt for ${operationType.toLowerCase()} request:`,
          {
            originalPrompt: customPrompt,
            previousQuestionsCount,
            questionNumberToModify,
          }
        );
      } else {
        // For modify/replace, also tell OpenAI to return all questions
        promptToUse = `IMPORTANT: You have ${previousQuestionsCount} existing questions in our conversation history. 
Please return ALL questions including any modifications requested.
User request: ${customPrompt}`;
        console.error(
          "🔍 [MODIFY] Enhanced prompt for modify/replace request:",
          {
            originalPrompt: customPrompt,
            previousQuestionsCount,
          }
        );
      }
    }

    // Extract subjectName, difficulty, and totalMarks from options
    // These should be in options (from controllers)
    // Note: In production, values might come as strings, so we need to convert
    const subjectName = (options as any)?.subjectName;
    const difficulty = (options as any)?.difficulty;

    // Extract and convert totalMarks to number (handle string conversion for production)
    const rawTotalMarks = (options as any)?.totalMarks;
    const apiTotalMarks =
      rawTotalMarks !== undefined && rawTotalMarks !== null
        ? typeof rawTotalMarks === "string"
          ? parseInt(rawTotalMarks, 10)
          : Number(rawTotalMarks)
        : undefined;

    // Validate the converted value (allow 0 as valid, only check if it's a valid number)
    const validApiTotalMarks =
      apiTotalMarks !== undefined && !isNaN(apiTotalMarks)
        ? apiTotalMarks
        : undefined;

    // Debug: Log apiTotalMarks flow
    console.error("🔍 [API TOTAL MARKS FLOW]:", {
      step: "generateWithOpenAI - Extracting from options",
      rawTotalMarks,
      rawTotalMarksType: typeof rawTotalMarks,
      optionsTotalMarks: (options as any)?.totalMarks,
      apiTotalMarks,
      validApiTotalMarks,
      apiTotalMarksType: typeof apiTotalMarks,
      apiTotalMarksIsValid: validApiTotalMarks !== undefined,
      optionsKeys: Object.keys(options || {}),
    });

    if (subjectName || difficulty || validApiTotalMarks) {
      console.error("📚 [PROMPT CONTEXT]:", {
        subjectName: subjectName || "not specified",
        difficulty: difficulty || "not specified",
        totalMarks: validApiTotalMarks || "not specified",
        totalMarksType: typeof validApiTotalMarks,
      });
    }

    // Debug: Log before passing to prompt builder
    console.error("🔍 [API TOTAL MARKS FLOW]:", {
      step: "generateWithOpenAI - Passing to buildDynamicBasePrompt",
      apiTotalMarks: validApiTotalMarks,
      apiTotalMarksType: typeof validApiTotalMarks,
      rawApiTotalMarks: apiTotalMarks,
    });

    const instructions = buildDynamicBasePrompt(
      `Document: ${fileName}. Use file_search automatically when generating questions.`,
      promptToUse,
      subjectName,
      difficulty,
      validApiTotalMarks
    );

    // Log the exact prompt being sent to OpenAI
    console.error("📤 [PROMPT TO OPENAI] User Prompt:", promptToUse);
    console.error("📤 [PROMPT TO OPENAI] Full Instructions:", instructions);

    // Debug: Check if totalMarks is in the prompt
    const totalMarksInPrompt =
      instructions.match(/totalMarks[:\s]*(\d+)/i) ||
      instructions.match(/Total Marks[:\s]*(\d+)/i);
    console.error("🔍 [API TOTAL MARKS FLOW]:", {
      step: "generateWithOpenAI - After prompt build",
      apiTotalMarksPassed: validApiTotalMarks,
      rawApiTotalMarks: apiTotalMarks,
      expectedTotalMarks: validApiTotalMarks,
      matchesExpected: totalMarksInPrompt
        ? parseInt(totalMarksInPrompt[1], 10) === validApiTotalMarks
        : false,
      totalMarksFoundInPrompt: totalMarksInPrompt
        ? totalMarksInPrompt[1]
        : "not found",
      promptContainsTotalMarks:
        instructions.includes("totalMarks") ||
        instructions.includes("Total Marks"),
    });

    // Build input message for Responses API
    // File attachment is only needed for the first message (when no previousResponseId)
    const isFirstMessage = !previousResponseId;

    // Use the enhanced prompt
    const enhancedPrompt = promptToUse;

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

    const userInput = [
      {
        role: "user" as const,
        content: currentMessageContent,
      },
    ];

    // Ensure tools are always provided if vector store exists
    if (!tools && vectorStoreId) {
      tools = [{ type: "file_search", vector_store_ids: [vectorStoreId] }];
    }

    if (!tools) {
      console.error(
        "❌ [ERROR] No file_search tool available - vector store may not be ready"
      );
    }

    // gpt-5-mini doesn't support temperature parameter
    const isGpt5Mini = modelToUse === "gpt-5-nano";

    // Calculate safe max_output_tokens based on model context and prompt size
    // Ensure enough tokens for question generation (15 questions need ~15k-20k tokens)
    const requestedMaxTokens =
      this.config.openai.maxCompletionTokens ||
      this.config.openai.maxTokens ||
      (isGpt5Mini ? 160000 : 20000); // Higher for gpt-5-mini (large sets), sufficient for gpt-4o-mini (15-20 questions)

    const safeMaxOutputTokens = this.calculateSafeMaxOutputTokens(
      modelToUse,
      instructions,
      userInput,
      requestedMaxTokens
    );

    // Build API parameters conditionally based on model
    const apiParams: any = {
      model: modelToUse,
      input: userInput as any,
      instructions,
      tools: tools || undefined,
      previous_response_id: previousResponseId,
      max_output_tokens: safeMaxOutputTokens, // Always set max_output_tokens for all models
    };

    if (isGpt5Mini) {
      // gpt-5-mini doesn't support temperature or reasoning parameter
      // Removing reasoning parameter to improve response speed
    } else {
      apiParams.temperature = this.config.openai.temperature ?? 0.3;
    }

    console.error("🔧 [API PARAMS]:", {
      model: modelToUse,
      isGpt5Mini,
      hasTemperature: !isGpt5Mini,
      maxOutputTokens: safeMaxOutputTokens,
      hasMaxOutputTokens: !!apiParams.max_output_tokens,
    });

    let response;
    try {
      response = await openai.responses.create(apiParams);
    } catch (error: any) {
      console.error("❌ [ERROR] OpenAI API call failed:", error.message);
      throw error;
    }

    // Extract content from Responses API output
    const outputArray = (response as any).output || [];

    // Strategy 1: Find message item with type === "message"
    let messageItem = outputArray.find((item: any) => item.type === "message");

    // Strategy 2: Use first output item if it has content (like smartQuestion.service.ts)
    if (!messageItem && outputArray.length > 0) {
      const firstItem = outputArray[0];
      if ("content" in firstItem) {
        messageItem = firstItem;
        console.error("✅ [DEBUG] Using first output item as message item");
      }
    }

    if (messageItem && "content" in messageItem) {
      const outputContent = (messageItem as any).content;
      console.error("🔍 [DEBUG] Output content type:", {
        isArray: Array.isArray(outputContent),
        isString: typeof outputContent === "string",
        length: Array.isArray(outputContent)
          ? outputContent.length
          : typeof outputContent === "string"
          ? outputContent.length
          : 0,
      });

      content = Array.isArray(outputContent)
        ? outputContent
            .map((c: any) => {
              // Handle different content types
              if (c.type === "output_text" && c.text) {
                return c.text;
              }
              if (c.type === "text" && c.text) {
                return c.text;
              }
              return c.text || String(c || "");
            })
            .join("")
        : String(outputContent || "");

      console.error("🔍 [DEBUG] Extracted content:", {
        contentLength: content.length,
        contentPreview: content.substring(0, 200),
      });
    } else {
      // Fallback: try to get output_text directly from response
      if ((response as any).output_text) {
        content = (response as any).output_text;
        console.error("✅ [DEBUG] Found output_text in response root");
      } else if ((response as any).text) {
        content = (response as any).text;
        console.error("✅ [DEBUG] Found text in response root");
      } else {
        console.error("❌ [DEBUG] No content found in response:", {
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
        // Log full response structure for debugging
        console.error(
          "🔍 [DEBUG] Full response structure:",
          JSON.stringify(response, null, 2).substring(0, 2000)
        );
      }
    }

    if (!content) {
      console.error(
        "❌ [ERROR] No content extracted from OpenAI response - returning empty array"
      );
      console.error(
        "🔍 [DEBUG] Full response for inspection:",
        JSON.stringify(response, null, 2)
      );
      const responseId = (response as any)?.id;
      return { questions: [], responseId };
    }
    let cleaned = content.trim();

    // Remove markdown code blocks
    if (cleaned.startsWith("```json")) {
      cleaned = cleaned
        .replace(/^```json\s*/i, "")
        .replace(/```\s*$/, "")
        .trim();
    } else if (cleaned.startsWith("```")) {
      cleaned = cleaned
        .replace(/^```\s*/, "")
        .replace(/```\s*$/, "")
        .trim();
    }

    // Extract JSON from text that contains explanations
    // Look for the first { and last } to extract JSON object
    const firstBrace = cleaned.indexOf("{");
    const lastBrace = cleaned.lastIndexOf("}");

    if (firstBrace !== -1 && lastBrace !== -1 && lastBrace > firstBrace) {
      // Extract JSON portion
      const jsonPart = cleaned.substring(firstBrace, lastBrace + 1);
      console.error("🔍 [DEBUG] Extracted JSON from text:", {
        originalLength: cleaned.length,
        jsonLength: jsonPart.length,
        hasLeadingText: firstBrace > 0,
        leadingText: cleaned.substring(0, Math.min(100, firstBrace)),
      });
      cleaned = jsonPart;
    }

    let parsed: any = {};
    try {
      console.error(
        "🔍 [DEBUG] Attempting to parse JSON, cleaned length:",
        cleaned.length
      );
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
          } catch {}
        }
      } catch {}

      // Check if OpenAI returned multiple JSON objects (not wrapped in array)
      // This happens when requesting 2+ questions
      const multipleObjectsMatch = cleaned.match(/\}\s*\{/);
      if (multipleObjectsMatch) {
        console.error(
          "🔍 [DEBUG] Detected multiple JSON objects, attempting to parse separately..."
        );
        try {
          // Split by }\n{ pattern and parse each object
          const objects = cleaned.split(/\}\s*\{/).map((part, idx, arr) => {
            // Re-add braces that were removed by split
            if (idx === 0) return part + "}";
            if (idx === arr.length - 1) return "{" + part;
            return "{" + part + "}";
          });

          const parsedObjects = objects.map((obj) => JSON.parse(obj.trim()));
          console.error(
            "✅ [DEBUG] Successfully parsed multiple objects:",
            parsedObjects.length
          );

          // Wrap in questions array
          parsed = { questions: parsedObjects };
          console.error(
            "✅ [DEBUG] Wrapped multiple objects in questions array"
          );
        } catch (multiError: any) {
          console.error(
            "❌ [ERROR] Failed to parse multiple objects:",
            multiError.message
          );
          // Fall through to single object extraction
        }
      }

      // If still not parsed, try to extract questions from incomplete JSON (common with gpt-5-mini)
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
              // Don't return empty - let salvage logic try
            }
          }
        }
      }
    }

    console.error("🔍 [DEBUG] Parsed JSON structure:", {
      hasQuestions: "questions" in parsed,
      questionsIsArray: Array.isArray(parsed?.questions),
      questionsLength: Array.isArray(parsed?.questions)
        ? parsed.questions.length
        : 0,
      parsedKeys: Object.keys(parsed),
    });

    let arr = Array.isArray(parsed?.questions) ? parsed.questions : [];

    // Handle case where OpenAI returns a single question object instead of an array
    // This happens when requesting just 1 question
    if (arr.length === 0 && parsed?.questionType && parsed?.questionText) {
      console.error(
        "🔍 [DEBUG] Detected single question object (not wrapped in array), wrapping it..."
      );
      arr = [parsed];
      console.error("✅ [DEBUG] Wrapped single question:", {
        questionType: parsed.questionType,
        questionText: parsed.questionText?.substring(0, 50),
      });
    }

    // Log raw JSON from OpenAI before mapping to internal shape
    try {
      console.error(
        "📦 [RAW_JSON] OpenAI questions before mapping:",
        JSON.stringify(arr, null, 2)
      );
    } catch {}

    if (arr.length === 0) {
      console.error("❌ [ERROR] No questions found in parsed response");
      console.error(
        "🔍 [DEBUG] Parsed object keys:",
        Object.keys(parsed || {})
      );
      console.error(
        "🔍 [DEBUG] Parsed object structure:",
        JSON.stringify(parsed, null, 2).substring(0, 1000)
      );
      // Salvage attempt: extract question objects from raw cleaned text
      try {
        const qIdx = cleaned.indexOf('"questions"');
        if (qIdx !== -1) {
          const openBracketIdx = cleaned.indexOf("[", qIdx);
          if (openBracketIdx !== -1) {
            const tail = cleaned.substring(openBracketIdx);
            const objectRegex = /\{[\s\S]*?\}/g;
            const matches = tail.match(objectRegex) || [];
            const salvaged: any[] = [];
            for (const m of matches) {
              try {
                const obj = JSON.parse(m);
                if (
                  obj &&
                  (obj.questionText || obj.question || obj.questionType)
                ) {
                  salvaged.push(obj);
                }
              } catch {}
            }
            if (salvaged.length > 0) {
              console.error(
                "✅ [DEBUG] Salvaged questions from raw text:",
                salvaged.length
              );
              arr = salvaged;
            }
          }
        }
      } catch {}
      // Check for alternative structures
      if (parsed?.data?.questions) {
        console.error("🔍 [DEBUG] Found questions in parsed.data.questions");
        arr = parsed.data.questions;
      } else if (parsed?.result?.questions) {
        console.error("🔍 [DEBUG] Found questions in parsed.result.questions");
        arr = parsed.result.questions;
      }

      if (arr.length === 0) {
        const responseId = (response as any)?.id;
        return { questions: [], responseId };
      }
    }

    if (arr.length > 0) {
      console.error("✅ [DEBUG] Found questions in parsed response:", {
        count: arr.length,
        firstQuestion: arr[0]
          ? {
              questionType: arr[0].questionType,
              questionText: arr[0].questionText?.substring(0, 50),
            }
          : null,
      });
      // Validate question count matches expected
      const expectedTotal =
        parsed?.questionSummary?.totalQuestions ||
        parsed?.totalQuestions ||
        options?.extractedPlan?.totalQuestions;
      if (expectedTotal && arr.length !== expectedTotal) {
        console.error(
          `⚠️ [WARNING] Question count mismatch! Expected ${expectedTotal}, got ${arr.length}`
        );
        console.error("🔍 [DEBUG] Expected plan:", options?.extractedPlan);
        console.error("🔍 [DEBUG] Actual questions generated:", arr.length);
      }
    }
    console.log("🔍 [DEBUG] Parsed OpenAI Response:", {
      hasQuestions: arr.length > 0,
      questionCount: arr.length,
      totalMarksInResponse: parsed?.totalMarks,
      parsedQuestions: arr.map((q: any) => ({
        questionType: q.questionType,
        marks: q.marks,
        questionText: q.questionText?.substring(0, 50) || "",
      })),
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
          confidence: this.config.openai.temperature ?? 0.6,
          source: "openai",
        },
      } as GeneratedQuestion;
    });

    const mappedTotalMarks = mapped.reduce((sum, q) => sum + (q.marks || 0), 0);
    console.log("🔍 [DEBUG] Mapped Questions from OpenAI:", {
      questionCount: mapped.length,
      totalMarks: mappedTotalMarks,
      questions: mapped.map((q) => ({
        id: q.id,
        type: q.type,
        marks: q.marks,
        question: q.question.substring(0, 50) + "...",
      })),
    });

    // Save response ID for conversation continuity (preliminary save)
    // NOTE: This is a preliminary save. The final save with questions will happen in generateSmartQuestions
    // and will overwrite this with the complete data including lastGeneratedQuestions
    try {
      const responseId = (response as any).id;
      const examId = (options as any)?.examId;
      const fileId = (options || {}).fileId;

      console.error("🔍 [SAVE RESPONSE ID] Attempting to save:", {
        responseId,
        examId: examId || "none",
        fileId,
        hasResponseId: !!responseId,
        hasExamId: !!examId,
        hasFileId: !!fileId,
      });

      if (responseId && (examId || fileId)) {
        // Use examId as PRIMARY key if provided, otherwise fall back to storageFileId
        const filter = examId ? { examId } : { storageFileId: fileId };

        console.error("🔍 [SAVE RESPONSE ID] Filter:", JSON.stringify(filter));

        // Only update previousResponseId and basic fields - don't touch lastGeneratedQuestions
        // The final save in generateSmartQuestions will update lastGeneratedQuestions
        const updateResult = await AIQuestionRunModel.updateOne(
          filter,
          {
            $set: {
              storageFileId: fileId, // Always save storageFileId (can reuse vector store)
              ...(examId ? { examId } : {}), // Save examId if provided
              previousResponseId: responseId,
              // NOTE: We intentionally do NOT update lastGeneratedQuestions here
              // It will be updated in the final save in generateSmartQuestions
            },
          },
          { upsert: true }
        );

        console.error("✅ [SAVE RESPONSE ID] Update result:", {
          matched: updateResult.matchedCount,
          modified: updateResult.modifiedCount,
          upserted: updateResult.upsertedCount,
          upsertedId: updateResult.upsertedId,
        });
        console.error("✅ [DEBUG] Saved previousResponseId:", responseId);

        // Verify the save by reading it back
        const verifyRun = await AIQuestionRunModel.findOne(filter);
        console.error("🔍 [VERIFY SAVE] Read back:", {
          found: !!verifyRun,
          _id: verifyRun?._id,
          examId: verifyRun?.examId,
          storageFileId: verifyRun?.storageFileId,
          previousResponseId: verifyRun?.previousResponseId,
          matches: verifyRun?.previousResponseId === responseId,
          createdAt: verifyRun?.createdAt,
          updatedAt: verifyRun?.updatedAt,
        });
      } else {
        console.error("⚠️ [WARNING] Cannot save previousResponseId:", {
          reason: !responseId
            ? "No responseId from OpenAI"
            : "No examId or fileId",
          responseId,
          examId,
          fileId,
        });
      }
    } catch (saveError: any) {
      console.error(
        "❌ [ERROR] Failed to save previousResponseId:",
        saveError.message
      );
      console.error("❌ [ERROR] Full error:", saveError);
    }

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
      "gpt-5-nano": 200000, // Higher context limit for gpt-5-mini
      "gpt-4o": 128000,
      "gpt-4o-mini": 128000,
      "gpt-4": 8192,
      "gpt-4-turbo": 128000,
      "gpt-3.5-turbo": 16385,
      "o1-preview": 200000,
      "o1-mini": 128000,
    };

    // Get model context limit (default to 128k for newer models)
    const contextLimit =
      modelContextLimits[model] ||
      modelContextLimits[model.split("-")[0] + "-4o"] ||
      128000;

    // Rough estimate: ~4 characters per token (conservative estimate)
    const estimateTokens = (text: string): number => {
      return Math.ceil(text.length / 4);
    };

    // Estimate prompt tokens
    const instructionsTokens = estimateTokens(instructions);
    const userInputText = JSON.stringify(userInput);
    const userInputTokens = estimateTokens(userInputText);

    // Add safety margin for system overhead, tools, etc. (10% of context - reduced to allow more output)
    const safetyMargin = Math.floor(contextLimit * 0.1);
    const estimatedPromptTokens = instructionsTokens + userInputTokens;
    const reservedTokens = estimatedPromptTokens + safetyMargin;

    // Calculate safe max output tokens
    const availableForOutput = contextLimit - reservedTokens;

    // Use requested value if provided, but cap it to safe limit
    // Ensure minimum of 15000 tokens for 15+ questions (each question ~800-1000 tokens with JSON structure)
    const requested = requestedMaxTokens || 20000;
    const safeMaxTokens = Math.min(
      requested,
      Math.max(availableForOutput, 15000) // Minimum 15000 tokens for 15+ questions
    );

    console.error("🔍 [MAX_OUTPUT_TOKENS] Calculation:", {
      model,
      contextLimit,
      instructionsTokens,
      userInputTokens,
      estimatedPromptTokens,
      safetyMargin,
      reservedTokens,
      availableForOutput,
      requested,
      safeMaxTokens,
    });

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

export const aiOpenAIQuestionService = new AIOpenAIQuestionService();
