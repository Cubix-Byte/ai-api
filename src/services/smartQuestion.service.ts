import OpenAI from "openai";
import { SmartVectorStore } from "./smartVectorStore.service";
import { fileProcessingService } from "./fileProcessing.service";
import { storageApiService } from "./storageApi.service";
import {
  SmartQuestionRequest,
  SmartQuestionOptions,
  GeneratedQuestion,
  QuestionMetadata,
  StreamingQuestionChunk,
  FileContent,
  DocumentChunk,
  VectorSearchResult,
} from "../types/smartQuestion.types";
import { QuestionType } from "../types/question.types";
import { createSmartQuestionConfig } from "../config/smartQuestion.config";

// Real OpenAI Setup
export const openai = new OpenAI({
  apiKey: process.env.OPENAI_API_KEY,
});

export class SmartQuestionService {
  private vectorStore: SmartVectorStore;
  private config: ReturnType<typeof createSmartQuestionConfig>;

  constructor() {
    this.vectorStore = new SmartVectorStore();
    this.config = createSmartQuestionConfig();
  }

  /**
   * Generate questions from uploaded file with streaming response
   */
  async *generateSmartQuestions(
    request: SmartQuestionRequest
  ): AsyncGenerator<StreamingQuestionChunk, void, unknown> {
    const sessionId = `session_${Date.now()}_${Math.random()
      .toString(36)
      .substr(2, 9)}`;

    try {
      // 1. Validate file and extract content
      yield this.createChunk("metadata", {
        sessionId,
        message: "Extracting file content...",
        timestamp: new Date().toISOString(),
      });

      const fileContent = await this.extractAndProcessFile(request.fileId);

      // Remove index-like or header-only lines
      // fileContent.content = fileContent.content
      //   .split("\n")
      //   .filter(
      //     (line) =>
      //       !/^(table of contents|index|contents|syllabus overview|page\s+\d+)/i.test(
      //         line.trim()
      //       )
      //   )
      //   .join("\n");

      // Use full document content for better grounding (no truncation)
      console.log(
        `📄 Extracted file content length: ${fileContent.content.length} characters`
      );
      console.log(
        `📄 File content preview (first 500 chars):\n${fileContent.content.slice(
          0,
          500
        )}`
      );
      console.log(
        `📄 File content preview (last 500 chars):\n${fileContent.content.slice(
          -500
        )}`
      );

      // 2. Store embeddings if not already stored
      yield this.createChunk("metadata", {
        sessionId,
        message: "Processing document embeddings...",
        timestamp: new Date().toISOString(),
      });

      await this.storeDocumentEmbeddings(request.fileId, fileContent);

      // 3. Generate questions based on question types
      yield this.createChunk("metadata", {
        sessionId,
        message: "Generating questions...",
        timestamp: new Date().toISOString(),
      });

      const questions: GeneratedQuestion[] = [];
      const startTime = Date.now();

      // Generate ALL questions in a SINGLE call using the dynamic prompt
      console.log(
        `🔧 Debug: Generating questions with custom prompt: ${request.customPrompt}`
      );

      const primaryType: QuestionType =
        Array.isArray(request.questionType) && request.questionType.length > 0
          ? (request.questionType[0] as QuestionType)
          : ("mcq" as QuestionType);

      const allQuestions = await this.generateQuestionsByType(
        request.fileId,
        primaryType, // Use first type if provided, else default to mcq
        fileContent.content,
        request.customPrompt,
        request.options
      );

      console.log(
        `🔧 Debug: Generated ${allQuestions.length} total questions in single call`
      );

      for (const question of allQuestions) {
        questions.push(question);
        yield this.createChunk("question", question, sessionId);
      }

      // 4. Send completion metadata
      const metadata: QuestionMetadata = {
        totalQuestions: questions.length,
        questionTypes: this.countQuestionsByType(questions),
        difficulty: this.countQuestionsByDifficulty(questions),
        processingTime: Date.now() - startTime,
        fileInfo: {
          fileName: fileContent.fileName,
          fileSize: fileContent.fileSize,
          mimeType: fileContent.mimeType,
        },
      };

      yield this.createChunk("complete", metadata, sessionId);
    } catch (error: any) {
      console.error("Error in generateSmartQuestions:", error);
      const errorMessage =
        error?.message || error?.toString() || "Unknown error occurred";
      yield this.createChunk("error", errorMessage, sessionId);
    }
  }

  /**
   * Extract and process file content
   */
  private async extractAndProcessFile(fileId: string): Promise<FileContent> {
    try {
      // Validate file type
      const metadata = await storageApiService.getFileMetadata(fileId);
      if (metadata.code !== 200) {
        throw new Error("File not found or access denied");
      }

      const fileData = metadata.data;
      if (!fileProcessingService.validateFileType(fileData.mimeType)) {
        throw new Error(`Unsupported file type: ${fileData.mimeType}`);
      }

      // Extract content
      const content = await storageApiService.extractFileContent(fileId);
      return content;
    } catch (error: any) {
      const errorMessage =
        error?.message || error?.toString() || "Unknown error";
      console.error(
        `Error in extractAndProcessFile for fileId ${fileId}:`,
        error
      );
      throw new Error(`Failed to process file: ${errorMessage}`);
    }
  }

  /**
   * Store document embeddings in vector store
   */
  private async storeDocumentEmbeddings(
    fileId: string,
    fileContent: FileContent
  ): Promise<void> {
    try {
      // Check if embeddings already exist
      const existingResults = await this.vectorStore.querySimilarChunks(
        fileContent.content.substring(0, 100),
        fileId,
        20
      );

      if (existingResults.length > 0) {
        console.log(`Embeddings already exist for file ${fileId}`);
        return;
      }

      // Chunk the content using the unified file processing service
      const chunks = fileProcessingService.chunkTextContent(
        fileContent.content,
        this.config.processing.chunkSize,
        this.config.processing.chunkOverlap
      );

      // Store embeddings
      await this.vectorStore.storeEmbeddings(fileId, chunks);
    } catch (error: any) {
      throw new Error(`Failed to store embeddings: ${error.message}`);
    }
  }

  /**
   * Generate questions for a specific type
   */
  private async generateQuestionsByType(
    fileId: string,
    questionType: QuestionType,
    fullDocumentContent: string,
    customPrompt?: string,
    options?: SmartQuestionOptions
  ): Promise<GeneratedQuestion[]> {
    try {
      // // Get relevant context from vector store
      // const context = await this.getRelevantContext(
      //   fileId,
      //   customPrompt || this.getDefaultPrompt(questionType)
      // );

      // Use full document content for grounding instead of limited vector slices
      let context = fullDocumentContent;

      // Intelligent truncation: Keep first 60% and last 40% if document is too large
      const MAX_CONTEXT_CHARS = 80000; // ~20k tokens, leaving room for output
      if (context.length > MAX_CONTEXT_CHARS) {
        const firstPart = context.slice(0, Math.floor(MAX_CONTEXT_CHARS * 0.6));
        const lastPart = context.slice(-Math.floor(MAX_CONTEXT_CHARS * 0.4));
        context = `${firstPart}\n\n[... middle section truncated for length ...]\n\n${lastPart}`;
        console.warn(
          `⚠️ Document truncated from ${fullDocumentContent.length} to ${context.length} chars (keeping beginning and end)`
        );
      }

      console.log(
        `📄 Full document context length: ${
          context ? context.length : 0
        } characters`
      );
      if (context && context.length > 0) {
        const previewStart = context.slice(0, 400);
        const previewEnd = context.slice(-400);
        console.log("📄 Context preview (start):", previewStart);
        if (context.length > 800) {
          console.log("📄 Context preview (end):", previewEnd);
        }
      }

      if (!context || context.trim().length === 0) {
        console.warn(
          "⚠️ Full document content empty, falling back to vector store context"
        );
        return await this.generateQuestionsByTypeWithVectorFallback(
          fileId,
          questionType,
          customPrompt,
          options
        );
      }

      // Generate questions using OpenAI
      const questions = await this.generateQuestionsWithOpenAI(
        context,
        questionType,
        customPrompt,
        options
      );

      return questions;
    } catch (error: any) {
      console.error(`Error generating ${questionType} questions:`, error);
      return [];
    }
  }

  private async generateQuestionsByTypeWithVectorFallback(
    fileId: string,
    questionType: QuestionType,
    customPrompt?: string,
    options?: SmartQuestionOptions
  ): Promise<GeneratedQuestion[]> {
    const context = await this.getRelevantContext(
      fileId,
      customPrompt || this.getDefaultPrompt(questionType)
    );

    if (!context || context.trim().length === 0) {
      console.warn(
        "⚠️ Vector store fallback also empty; returning no questions for",
        questionType
      );
      return [];
    }

    return this.generateQuestionsWithOpenAI(
      context,
      questionType,
      customPrompt,
      options
    );
  }

  /**
   * Parse question type quantities from custom prompt
   */
  private parseQuestionTypeQuantities(
    customPrompt?: string,
    questionTypes: QuestionType[] = [],
    defaultMaxQuestions: number = 5
  ): { [key in QuestionType]: number } {
    const quantities: { [key in QuestionType]: number } = {} as any;

    // Initialize with default quantities
    questionTypes.forEach((type) => {
      quantities[type] = defaultMaxQuestions;
    });

    if (!customPrompt) {
      return quantities;
    }

    // Parse complex prompts like "generate 5 mcq 3 truefalse 2 subjective"
    const patterns = [
      {
        pattern:
          /(\d+)\s*(?:mcq|multiple.?choice|multiple.?choice.?questions?)/gi,
        type: "mcq" as QuestionType,
      },
      {
        pattern: /(\d+)\s*(?:true.?false|tf|true.?false.?questions?)/gi,
        type: "trueFalse" as QuestionType,
      },
      {
        pattern:
          /(\d+)\s*(?:subjective|open|subjective.?questions?|open.?ended)/gi,
        type: "subjective" as QuestionType,
      },
      {
        pattern: /(\d+)\s*(?:poll|polling|poll.?questions?)/gi,
        type: "poll" as QuestionType,
      },
      {
        pattern:
          /(\d+)\s*(?:fill.?blank|fill.?in.?blank|fill.?in.?the.?blank|fill.?blanks)/gi,
        type: "fillInTheBlank" as QuestionType,
      },
      {
        pattern: /(\d+)\s*(?:short.?answer|short.?answers?)/gi,
        type: "shortAnswer" as QuestionType,
      },
      {
        pattern: /(\d+)\s*(?:long.?answer|long.?answers?|essay)/gi,
        type: "longAnswer" as QuestionType,
      },
      {
        pattern: /(\d+)\s*(?:matching|match)/gi,
        type: "matching" as QuestionType,
      },
      {
        pattern: /(\d+)\s*(?:brainstorming|brainstorm)/gi,
        type: "brainstorming" as QuestionType,
      },
    ];

    patterns.forEach(({ pattern, type }) => {
      // Use exec instead of match to properly capture groups
      const regex = new RegExp(pattern.source, pattern.flags);
      const match = regex.exec(customPrompt);
      console.log(
        `🔧 Debug: Testing pattern ${pattern} for type ${type}, match: ${match}`
      );
      if (match && match[1] && questionTypes.includes(type)) {
        quantities[type] = parseInt(match[1]);
        console.log(
          `🔧 Debug: Parsed ${quantities[type]} questions for ${type} from prompt`
        );
      } else {
        console.log(
          `🔧 Debug: No match or type not in questionTypes for ${type}`
        );
      }
    });

    return quantities;
  }

  /**
   * Get relevant context from vector store
   */
  private async getRelevantContext(
    fileId: string,
    prompt: string
  ): Promise<string> {
    try {
      console.log(
        `🔧 Debug: Getting context for fileId: ${fileId}, prompt: ${prompt.substring(
          0,
          100
        )}...`
      );

      const results = await this.vectorStore.querySimilarChunks(
        prompt,
        fileId,
        this.config.vectorstore.topK
      );

      console.log(`🔧 Debug: Found ${results.length} chunks from vector store`);
      console.log(
        `🔧 Debug: Chunk contents:`,
        results.map((r) => r.content.substring(0, 100) + "...")
      );

      const context = results.map((result) => result.content).join("\n\n");
      console.log(
        `🔧 Debug: Final context length: ${context.length} characters`
      );

      return context;
    } catch (error: any) {
      console.error("Error getting relevant context:", error);
      return "";
    }
  }

  /**
   * Dynamically builds a robust, syllabus-grounded quiz generation prompt.
   * It merges user prompt + extracted document context.
   */

  private buildDynamicBasePrompt(
    context: string,
    userPrompt?: string,
    includeExplanations: boolean = false,
    isRetry: boolean = false
  ): string {
    // Step 1: Extract plan
    const { types, totalMarks, totalQuestions } = userPrompt
      ? this.extractQuestionPlan(userPrompt)
      : { types: {}, totalMarks: 50, totalQuestions: 0 };

    // Step 2: Calculate proper marks distribution
    const marksDistribution = this.calculateMarksDistribution(
      types,
      totalMarks || 50,
      totalQuestions || 0
    );

    const typeSummary = Object.entries(types)
      .map(([type, count]) => {
        const totalForType = marksDistribution[type] || 0;
        const avgMarks = count > 0 ? Math.round(totalForType / count) : 0;
        return `${count} ${type.replace(
          /_/g,
          " "
        )} (${avgMarks} marks each = ${totalForType} marks total)`;
      })
      .join(", ");

    const totalSummary = totalQuestions
      ? `Total questions: ${totalQuestions}`
      : "";

    const markSummary = totalMarks ? `Total marks: ${totalMarks}` : "";

    const retryWarning = isRetry
      ? `\n\n⚠️ RETRY ATTEMPT: Previous generation was incomplete or had errors. Please ensure you generate EXACTLY ${totalQuestions} complete questions with all required fields.\n`
      : "";

    return `
  You are an expert educational teacher and exam paper designer.  
Your task is to create a complete, balanced, and context-aware exam based STRICTLY on the provided educational material.

DO NOT invent facts or include irrelevant data like index pages, headers, or generic information.  
Every question must directly reflect the concepts, facts, and topics found in the provided material.

---

### 📘 SOURCE MATERIAL
${context}

---

### 🧾 USER REQUEST
${
  userPrompt ||
  "Generate a set of mixed question types (MCQ, True/False, Short Answer, Long Answer) with varying difficulty."
}

---

### 🧮 AUTO-DETECTED QUESTION PLAN
${
  typeSummary ||
  "If not specified, generate a balanced distribution of 5 MCQ, 5 True/False, 5 Short Answer, and 5 Long Answer questions."
}
${totalSummary ? `\n${totalSummary}` : ""}
${markSummary ? `\n${markSummary}` : ""}

---

###🔒 Rules:

Use only factual and conceptual information from the provided material.

Do NOT use or include text from the syllabus outline, table of contents, learning outcomes, or instructions (e.g., “students will learn…”).

Do NOT invent new facts or add outside knowledge.

Avoid quoting full paragraphs from the material; paraphrase naturally when needed.

Each question must be clear, unambiguous, and relevant to the content.


### 🎯 EXAM CREATION RULES

1. **Follow the Plan Strictly**
   - Generate exactly the number and type of questions requested.
  - Tag every question with its 'questionType'.
   - Arrange questions in the order specified by the user (e.g., MCQ → True/False → Short → Long).

2. **Difficulty Progression**
   - Start with easy questions, then medium, and finally hard.
   - Difficulty balance:
     - Easy ≈ 30–40%
     - Medium ≈ 40–50%
     - Hard ≈ 10–20%

3. **Marks Allocation**
   - Total marks = ${totalMarks || 50}.
   - Allocate marks proportionally based on question type and difficulty.
   - Ensure the total adds up to exactly ${totalMarks || 50} marks.

4. **Question Coverage**
   - Draw questions from the entire document (beginning, middle, end).
   - Avoid focusing only on introductions or summaries.
   - Ensure variety and complete conceptual coverage.

5. **Explanations**
   - Provide short, teacher-level explanations that clarify why the correct answer is correct.
   - Explanations should be factual and concise.

6. **No Nonsense or Generic Content**
   - Every question must make sense and be contextually grounded.
   - No vague wording like “what do you think” or “discuss in your own words.”
   - Do not ask questions outside the scope of the provided text.

---

### 🧠 FIELD REQUIREMENTS

Each question must include the following fields:

- 'questionType': one of "mcq", "true_false", "short_answer", "long_answer", "fill_in_the_blank" (required)
- 'questionText': the actual question text (required)
- 'options': array of 4 options (MCQ only) (required for MCQ)
- 'correctAnswer': correct option or value (required)
- 'marks': integer marks per question (required)
- 'difficulty': one of "easy", "medium", "hard" (required)
- 'explanation': explanation of why the answer is correct (required)

---

### 💯 MARKING CRITERIA

| Type | Typical Marks | Notes |
|------|----------------|-------|
| MCQ | 1 mark each | 4 options, 1 correct |
| True/False | 1 mark each | Must include explanation |
| Fill-in-the-Blank | 2 marks each | Based on key terms or definitions |
| Short Answer | 3 marks each | 2–3 sentences, factual |
| Long Answer | 5 marks each | 5–6 sentences, analytical |

Ensure total = ${totalMarks || 50} marks.

---

### 📊 OUTPUT FORMAT (STRICT JSON ONLY)

Return a single valid JSON object (no markdown, no commentary):
{
  "totalMarks": ${totalMarks || 50},
  "questionSummary": {
    "totalQuestions": ${totalQuestions || 20},
    "distribution": {
      "easy": "<count>",
      "medium": "<count>",
      "hard": "<count>"
    }
  },
  "questions": [
    {
      "questionType": "mcq" | "true_false" | "short_answer" | "long_answer" | "fill_in_the_blank",
      "questionText": "string (non-empty, precise, based on context)",
      "options": ["string", "string", "string", "string"],
      "correctAnswer": "string or boolean",
      "marks": <integer>,
      "difficulty": "easy" | "medium" | "hard",
      "explanation": "string (teacher-style, factual, concise)"
    }
  ]
}
✅ VALIDATION CHECKLIST
Before returning, verify:
All required question fields exist and are non-empty.
MCQs contain exactly 4 options.
True/False answers are "true" or "false" (as strings).
Total marks = ${totalMarks || 50}.
Total number of questions = ${totalQuestions || "as requested"}.
JSON is valid and parseable.
🧠 Your Role:
Act as a knowledgeable teacher designing an actual exam paper.
Every question must test comprehension, understanding, or application of the material — never randomness.
Begin generating the exam now.

  `;
  }
  private buildDynamicBasePromptOld(
    context: string,
    questionType: QuestionType,
    userPrompt?: string,
    includeExplanations?: boolean
  ): string {
    const baseJsonStructure = {
      MCQ: `
      {
        "question": "string",
        "options": ["string"],
        "answer": "string",
        "explanation": "string",
        "difficulty": "easy|medium|hard",
        "imageUrl": "string | null",
        "videoUrl": "string | null"
      }`,
      TRUE_FALSE: `
      {
        "question": "string",
        "answer": "true|false",
        "explanation": "string",
        "difficulty": "easy|medium|hard",
        "imageUrl": "string | null",
        "videoUrl": "string | null"
      }`,
      SHORT_ANSWER: `
      {
        "question": "string",
        "answer": "string",
        "explanation": "string",
        "difficulty": "easy|medium|hard",
        "imageUrl": "string | null",
        "videoUrl": "string | null"
      }`,
      LONG_ANSWER: `
      {
        "question": "string",
        "answer": "string",
        "explanation": "string",
        "difficulty": "easy|medium|hard",
        "imageUrl": "string | null",
        "videoUrl": "string | null"
      }`,
    };

    // Choose structure based on type
    const structure =
      questionType.toLowerCase().includes("true") ||
      questionType.toLowerCase().includes("false")
        ? baseJsonStructure.TRUE_FALSE
        : questionType.toLowerCase().includes("short")
        ? baseJsonStructure.SHORT_ANSWER
        : questionType.toLowerCase().includes("long")
        ? baseJsonStructure.LONG_ANSWER
        : baseJsonStructure.MCQ;
    return `
You are an expert academic exam generator. Your goal is to create a balanced, high-quality quiz based STRICTLY on the provided educational material.
Do NOT invent facts or use irrelevant text such as table of contents or index material.

DO NOT invent facts or create generic questions unrelated to the content.
DO NOT use text from the table of contents, page numbers, headers, or index pages.

---

### 📘 SOURCE MATERIAL
Use ONLY the following content as your knowledge base:
${context}

---
### USER INSTRUCTIONS
${
  userPrompt ||
  "Generate a quiz with multiple question types and difficulty levels."
}

---
### QUIZ GENERATION RULES
1. Use only information from the context above.
2. Avoid generic, vague, or irrelevant questions.
3. Supported question types (case-insensitive):
   - Multiple Choice Questions (MCQ)
   - Fill in the Blank
   - True/False
   - Short Answer
   - Long Answer
4. Difficulty levels:
   - Easy (recall/basic)
   - Medium (application/understanding)
   - Hard (analysis/evaluation)
5. If the user specifies total marks, distribute them roughly:
   - Easy ≈ 30–40%
   - Medium ≈ 40–50%
   - Hard ≈ 10–20%
   Ensure the sum of marks equals the total specified by the user.
6. If question type counts are provided (e.g., 5 MCQ, 5 True/False, etc.), follow them exactly.
7. Questions must start easy and become progressively more difficult.
8. Ensure balanced coverage across the ENTIRE document:
   - ~1/3 from the early section
   - ~1/3 from the middle section
   - ~1/3 from the end section
9. Each question must be unique, meaningful, and contextually accurate.
10. Include explanations: ${includeExplanations}

---
### OUTPUT FORMAT (Strict JSON)
Return ONLY valid JSON in this format:

{
  "totalMarks": <number>,
  "questionSummary": {
    "totalQuestions": <number>,
    "distribution": {
      "easy": <count>,
      "medium": <count>,
      "hard": <count>
    }
  },
  "questions": [${structure}]
  }
}

---
### OUTPUT RULES
- Output must be valid JSON (no markdown, no text outside JSON).
- Each question’s marks must be assigned according to its difficulty.
- Include explanations: ${includeExplanations}
- The total marks must equal the total specified (e.g., 50).
- Questions should cover early, middle, and late sections of the document.
- DO NOT reference “index,” “contents,” or “page” lines.
-Set "imageUrl" and "videoUrl" to null unless specifically requested
`;
  }

  /**
   * Generate questions using OpenAI API with automatic retry and quality assurance
   */
  private async generateQuestionsWithOpenAI(
    context: string,
    questionType: QuestionType,
    customPrompt?: string,
    options?: SmartQuestionOptions
  ): Promise<GeneratedQuestion[]> {
    const MAX_ATTEMPTS = 2;
    const requestedPlan = this.extractQuestionPlan(customPrompt || "");

    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      try {
        console.log(`\n🎯 Generation Attempt ${attempt}/${MAX_ATTEMPTS}`);

        // 🧠 1️⃣ Build full dynamic base prompt (context + user prompt)
        const prompt = this.buildDynamicBasePrompt(
          context,
          customPrompt,
          options?.includeExplanations ?? true, // Always include explanations
          attempt > 1 // Add extra emphasis on retry
        );

        console.log(
          `🤖 Sending to OpenAI - Context length: ${context.length} chars, Prompt total length: ${prompt.length} chars`
        );
        if (attempt === 1) {
          console.log(
            `🤖 Context being sent (first 600 chars):\n${context.slice(0, 600)}`
          );
          console.log(
            `🤖 Context being sent (last 600 chars):\n${context.slice(-600)}`
          );
        }

        // Use Responses API for gpt-5, Chat Completions for others
        const useResponsesAPI = this.config.openai.model === "gpt-5";
        const modelToUse = useResponsesAPI
          ? "gpt-4o"
          : this.config.openai.model || "gpt-4o";

        console.log(
          `🤖 Using ${
            useResponsesAPI ? "Responses API" : "Chat Completions"
          } with model: ${modelToUse} (config had: ${this.config.openai.model})`
        );

        let content: string;

        if (useResponsesAPI) {
          // Use Responses API - simpler parameters, relies on prompt for JSON format
          const jsonPrompt = `${prompt}\n\nIMPORTANT: You MUST respond with ONLY valid JSON. Do NOT include any markdown formatting, explanations, or text outside the JSON object.`;

          const response = await openai.responses.create({
            model: modelToUse,
            input: [
              {
                role: "system",
                content:
                  this.getSystemPrompt(questionType) +
                  "\n\nYou must respond with valid JSON only, no markdown formatting.",
              },
              {
                role: "user",
                content: jsonPrompt,
              },
            ],
            max_output_tokens:
              this.config.openai.maxCompletionTokens ??
              this.config.openai.maxTokens ??
              8000,
          });

          // Extract content from Responses API output
          const outputItem = response.output?.[0];
          if (outputItem && "content" in outputItem) {
            const outputContent = outputItem.content;
            content = Array.isArray(outputContent)
              ? outputContent.map((c: any) => c.text || "").join("")
              : String(outputContent || "");
          } else {
            content = "";
          }
        } else {
          // Use Chat Completions API
          const response = await openai.chat.completions.create({
            model: modelToUse,
            messages: [
              {
                role: "system",
                content: this.getSystemPrompt(questionType),
              },
              {
                role: "user",
                content: prompt,
              },
            ],
            max_completion_tokens:
              this.config.openai.maxCompletionTokens ??
              this.config.openai.maxTokens ??
              8000,
            temperature: this.config.openai.temperature ?? 0.6,
            response_format: { type: "json_object" },
          });

          content = response.choices[0]?.message?.content ?? "";
        }

        if (!content) {
          throw new Error("No content received from OpenAI");
        }

        console.log(
          "🔍 Raw GPT output (first 500 chars):",
          content.slice(0, 500)
        );

        console.log(
          `🔧 Debug: OpenAI response content:`,
          content.substring(0, 500) + "..."
        );

        // Clean markdown formatting if present (Responses API sometimes adds it)
        let cleanedContent = content.trim();
        if (cleanedContent.startsWith("```json")) {
          cleanedContent = cleanedContent
            .replace(/^```json\s*/i, "")
            .replace(/```\s*$/, "")
            .trim();
          console.log("🧹 Cleaned markdown formatting from response");
        } else if (cleanedContent.startsWith("```")) {
          cleanedContent = cleanedContent
            .replace(/^```\s*/, "")
            .replace(/```\s*$/, "")
            .trim();
          console.log("🧹 Cleaned generic markdown formatting from response");
        }

        const parsed = JSON.parse(cleanedContent);
        console.log(
          `🔧 Debug: Parsed response structure:`,
          JSON.stringify(parsed, null, 2).substring(0, 2000)
        );

        // Log first question in detail to verify fields
        if (parsed.questions && parsed.questions.length > 0) {
          console.log(
            `🔍 First question raw data:`,
            JSON.stringify(parsed.questions[0], null, 2)
          );
          console.log(
            `🔍 Has correctAnswer field? ${
              parsed.questions[0].correctAnswer !== undefined
            }`
          );
          console.log(
            `🔍 Has answer field? ${parsed.questions[0].answer !== undefined}`
          );
          console.log(
            `🔍 Has explanation field? ${
              parsed.questions[0].explanation !== undefined
            }`
          );
        }

        let questions = this.parseQuestionsFromResponse(parsed, questionType);
        console.log(
          `🔧 Debug: Parsed ${questions.length} questions from response`
        );

        // Log first parsed question to verify field mapping
        if (questions.length > 0) {
          console.log(
            `🔍 First parsed question:`,
            JSON.stringify(questions[0], null, 2)
          );
        }

        // Adjust marks to match total
        questions = this.adjustMarksToTotal(
          questions,
          requestedPlan.totalMarks || 50
        );

        // Validate question count and quality
        const invalidQuestions = questions.filter(
          (q) =>
            !q.question ||
            (!q.answer && q.type !== "subjective" && q.type !== "open") ||
            !q.explanation
        );

        const isComplete =
          (!requestedPlan.totalQuestions ||
            questions.length === requestedPlan.totalQuestions) &&
          invalidQuestions.length === 0;

        if (isComplete) {
          console.log(`✅ Generation successful!`);
          console.log(
            `   - Total questions: ${questions.length}/${
              requestedPlan.totalQuestions || "N/A"
            }`
          );
          console.log(`   - All questions have required fields`);
          return questions;
        }

        // Not complete - log issues
        console.warn(`⚠️ Generation incomplete on attempt ${attempt}:`);
        if (
          requestedPlan.totalQuestions &&
          questions.length !== requestedPlan.totalQuestions
        ) {
          console.warn(
            `   - Expected ${requestedPlan.totalQuestions} questions, got ${questions.length}`
          );
        }
        if (invalidQuestions.length > 0) {
          console.warn(
            `   - ${invalidQuestions.length} questions missing required fields`
          );
        }

        if (attempt < MAX_ATTEMPTS) {
          console.log(`🔄 Retrying (${attempt + 1}/${MAX_ATTEMPTS})...`);
          await new Promise((resolve) => setTimeout(resolve, 2000)); // Wait 2 seconds
          continue;
        }

        // Last attempt - return what we have
        console.warn(
          `⚠️ Max attempts reached. Returning ${questions.length} questions (may be incomplete)`
        );
        return questions;
      } catch (error: any) {
        console.error(`❌ Error on attempt ${attempt}:`, error.message);

        if (attempt < MAX_ATTEMPTS) {
          console.log(
            `🔄 Retrying after error (${attempt + 1}/${MAX_ATTEMPTS})...`
          );
          await new Promise((resolve) => setTimeout(resolve, 2000));
          continue;
        }

        throw new Error(
          `Failed to generate questions after ${MAX_ATTEMPTS} attempts: ${error.message}`
        );
      }
    }

    throw new Error("Failed to generate questions");
  }

  /**
   * Adjust question marks to match exact total
   */
  private adjustMarksToTotal(questions: any[], targetTotal: number): any[] {
    // Calculate current total
    const currentTotal = questions.reduce((sum, q) => sum + (q.marks || 0), 0);

    console.log(
      `📊 Marks validation: current ${currentTotal}, target ${targetTotal}`
    );

    if (currentTotal === targetTotal) {
      console.log(`✅ Marks total is correct!`);
      return questions;
    }

    const difference = targetTotal - currentTotal;
    console.log(`⚠️ Adjusting marks by ${difference} to match target`);

    // Create a copy to avoid mutating original
    const adjustedQuestions = questions.map((q) => ({ ...q }));

    if (difference > 0) {
      // Need to add marks - distribute across questions, prioritizing harder ones
      let remaining = difference;

      // Sort by difficulty (hard first) and current marks
      const sortedIndices = adjustedQuestions
        .map((q, i) => ({ q, i }))
        .sort((a, b) => {
          const diffOrder = { hard: 0, medium: 1, easy: 2 };
          const diffA =
            diffOrder[a.q.difficulty as keyof typeof diffOrder] ?? 1;
          const diffB =
            diffOrder[b.q.difficulty as keyof typeof diffOrder] ?? 1;
          if (diffA !== diffB) return diffA - diffB;
          return (b.q.marks || 0) - (a.q.marks || 0);
        });

      for (const { i } of sortedIndices) {
        if (remaining <= 0) break;
        adjustedQuestions[i].marks = (adjustedQuestions[i].marks || 0) + 1;
        remaining--;
      }
    } else if (difference < 0) {
      // Need to reduce marks - reduce from easier questions first
      let remaining = Math.abs(difference);

      // Sort by difficulty (easy first) and current marks (higher marks first within same difficulty)
      const sortedIndices = adjustedQuestions
        .map((q, i) => ({ q, i }))
        .sort((a, b) => {
          const diffOrder = { easy: 0, medium: 1, hard: 2 };
          const diffA =
            diffOrder[a.q.difficulty as keyof typeof diffOrder] ?? 1;
          const diffB =
            diffOrder[b.q.difficulty as keyof typeof diffOrder] ?? 1;
          if (diffA !== diffB) return diffA - diffB;
          // Sort by marks descending within same difficulty (reduce from higher marks first)
          return (b.q.marks || 0) - (a.q.marks || 0);
        });

      // Multi-pass reduction: keep looping until we've reduced enough
      let passCount = 0;
      const maxPasses = 10;

      while (remaining > 0 && passCount < maxPasses) {
        let reducedInThisPass = false;

        for (const { i } of sortedIndices) {
          if (remaining <= 0) break;

          // Calculate minimum mark based on difficulty
          const minMark = adjustedQuestions[i].difficulty === "hard" ? 2 : 1;

          if (adjustedQuestions[i].marks > minMark) {
            adjustedQuestions[i].marks--;
            remaining--;
            reducedInThisPass = true;
          }
        }

        // If we couldn't reduce anything in this pass, break to avoid infinite loop
        if (!reducedInThisPass) {
          console.warn(
            `⚠️ Could not reduce all ${Math.abs(
              difference
            )} marks. ${remaining} marks remaining. Some questions are at minimum marks.`
          );
          break;
        }

        passCount++;
      }
    }

    const newTotal = adjustedQuestions.reduce(
      (sum, q) => sum + (q.marks || 0),
      0
    );
    console.log(
      `📊 After adjustment: ${newTotal} marks (target: ${targetTotal})`
    );

    return adjustedQuestions;
  }

  /**
   * Calculate proper marks distribution across question types
   * Ensures total marks equals exactly the requested amount
   */
  private calculateMarksDistribution(
    types: Record<string, number>,
    totalMarks: number,
    totalQuestions: number
  ): Record<string, number> {
    const distribution: Record<string, number> = {};

    if (Object.keys(types).length === 0 || totalQuestions === 0) {
      return distribution;
    }

    // Define marks per question based on complexity
    const marksPerQuestion: Record<string, number> = {
      mcq: 1,
      true_false: 1,
      fill_in_the_blank: 2,
      short_answer: 3,
      long_answer: 5,
    };

    // Calculate marks for each type based on count and complexity
    let calculatedTotal = 0;
    const typeKeys = Object.keys(types);

    typeKeys.forEach((type) => {
      const count = types[type];
      const marksEach = marksPerQuestion[type] || 2;
      const typeTotal = count * marksEach;
      distribution[type] = typeTotal;
      calculatedTotal += typeTotal;
    });

    // Adjust to match exact total marks if there's a difference
    if (calculatedTotal !== totalMarks) {
      const difference = totalMarks - calculatedTotal;
      console.log(
        `📊 Adjusting marks: calculated ${calculatedTotal}, target ${totalMarks}, difference ${difference}`
      );

      // Distribute the difference proportionally
      const adjustment = difference / typeKeys.length;
      let remaining = difference;

      typeKeys.forEach((type, index) => {
        if (index === typeKeys.length - 1) {
          // Last type gets all remaining marks
          distribution[type] += remaining;
        } else {
          // Distribute proportionally
          const adjust = Math.round(adjustment);
          distribution[type] += adjust;
          remaining -= adjust;
        }

        // Ensure no negative marks
        if (distribution[type] < 0) {
          remaining += Math.abs(distribution[type]);
          distribution[type] = 0;
        }
      });
    }

    // Calculate individual marks per question for the prompt
    const marksPerQuestionBreakdown: Record<string, string> = {};
    typeKeys.forEach((type) => {
      const count = types[type];
      const totalForType = distribution[type];
      const avgMarks = Math.round(totalForType / count);
      marksPerQuestionBreakdown[
        type
      ] = `${avgMarks} marks each (${totalForType} total)`;
    });

    console.log(`📊 Final marks distribution:`, distribution);
    console.log(`📊 Per question breakdown:`, marksPerQuestionBreakdown);
    console.log(
      `📊 Total marks: ${Object.values(distribution).reduce(
        (a, b) => a + b,
        0
      )} / ${totalMarks}`
    );

    return distribution;
  }

  /**
   * Build the prompt for question generation
   */
  private buildQuestionPrompt(
    context: string,
    questionType: QuestionType,
    customPrompt?: string,
    options?: SmartQuestionOptions
  ): string {
    const basePrompt = customPrompt || this.getDefaultPrompt(questionType);
    const difficulty = options?.difficulty || "medium";
    const maxQuestions = options?.maxQuestions || 5;
    const includeExplanations = options?.includeExplanations || false;

    console.log(
      `🔧 Debug: buildQuestionPrompt - maxQuestions: ${maxQuestions}, questionType: ${questionType}`
    );

    // Detect if user requested media (images, diagrams, or videos)
    const requiresImages = /(images?|diagrams?|visuals?)/i.test(basePrompt);
    const requiresVideos = /videos?/i.test(basePrompt);
    const requiresMedia = requiresImages || requiresVideos; // Only include media if explicitly requested

    // Detect mixed question requests (MCQ, True/False, Subjective, etc.)
    const isMixedPrompt =
      customPrompt &&
      /(mcq|multiple\s*choice).*(true|false|subjective|short|long)/i.test(
        customPrompt
      );

    // Custom description for mixed or single question types
    let taskDescription = isMixedPrompt
      ? `Based on the custom prompt "${customPrompt}", generate ${questionType} questions that complement the overall mixed assessment request.`
      : `Generate EXACTLY ${maxQuestions} ${questionType} questions based on the above context.`;

    // Define example JSON structure according to type
    const baseJsonStructure = {
      MCQ: `
      {
        "question": "string",
        "options": ["string"],
        "answer": "string",
        "explanation": "string",
        "difficulty": "easy|medium|hard",
        "imageUrl": "string | null",
        "videoUrl": "string | null"
      }`,
      TRUE_FALSE: `
      {
        "question": "string",
        "answer": "true|false",
        "explanation": "string",
        "difficulty": "easy|medium|hard",
        "imageUrl": "string | null",
        "videoUrl": "string | null"
      }`,
      SHORT_ANSWER: `
      {
        "question": "string",
        "answer": "string",
        "explanation": "string",
        "difficulty": "easy|medium|hard",
        "imageUrl": "string | null",
        "videoUrl": "string | null"
      }`,
      LONG_ANSWER: `
      {
        "question": "string",
        "answer": "string",
        "explanation": "string",
        "difficulty": "easy|medium|hard",
        "imageUrl": "string | null",
        "videoUrl": "string | null"
      }`,
    };

    // Choose structure based on type
    const structure =
      questionType.toLowerCase().includes("true") ||
      questionType.toLowerCase().includes("false")
        ? baseJsonStructure.TRUE_FALSE
        : questionType.toLowerCase().includes("short")
        ? baseJsonStructure.SHORT_ANSWER
        : questionType.toLowerCase().includes("long")
        ? baseJsonStructure.LONG_ANSWER
        : baseJsonStructure.MCQ;

    // Split context into sections to force coverage
    const contextLength = context.length;
    const sectionSize = Math.floor(contextLength / 3);
    const section1 = context.slice(0, sectionSize);
    const section2 = context.slice(sectionSize, sectionSize * 2);
    const section3 = context.slice(sectionSize * 2);

    // Final prompt with explicit section markers
    return `
  DOCUMENT SECTIONS (You MUST generate questions from ALL THREE sections):
  
  === SECTION 1 (Beginning) ===
  ${section1}
  
  === SECTION 2 (Middle) ===
  ${section2}
  
  === SECTION 3 (End) ===
  ${section3}
  
  Task: ${taskDescription}

Requirements:
  - Generate EXACTLY ${maxQuestions} questions (not more, not less)
- Difficulty level: ${difficulty}
- Question type: ${questionType}
- Include explanations: ${includeExplanations}
- Base prompt: ${basePrompt}

  MANDATORY COVERAGE RULES:
  - You MUST generate questions from ALL THREE SECTIONS above
  - Distribute questions evenly: ~${Math.floor(
    maxQuestions / 3
  )} from Section 1, ~${Math.floor(
      maxQuestions / 3
    )} from Section 2, ~${Math.ceil(maxQuestions / 3)} from Section 3
  - DO NOT generate all questions from Section 1 only
  - Each question must reference specific content from its source section
  - Verify you've covered beginning, middle, AND end of the document
  
  ${
    requiresMedia
      ? `${
          requiresImages
            ? `IMAGES REQUESTED: Return actual, working image URLs or null:
  - ONLY return imageUrl if you can provide a real, working educational image URL relevant to the topic
  - If you cannot provide a real, working image URL, use "imageUrl": null
  - Do NOT generate placeholder, example, or fake URLs
  - Do NOT use URLs like "https://example.com", "https://via.placeholder.com", or any non-functional URLs
  - ONLY use real, accessible image URLs from actual educational image services
  - IMPORTANT: If no suitable real image URL exists, ALWAYS use null`
            : ""
        }
  ${
    requiresVideos
      ? `VIDEOS REQUESTED: Return actual, working video URLs or null:
  - ONLY return videoUrl if you can provide a real, working educational video URL relevant to the topic
  - If you cannot provide a real, working video URL, use "videoUrl": null
  - Do NOT generate placeholder, example, or fake URLs
  - Do NOT use URLs like "https://example.com" or any non-functional URLs
  - ONLY use real, accessible video URLs from actual educational video services
  - IMPORTANT: If no suitable real video URL exists, ALWAYS use null`
      : ""
  }`
      : `Images or videos are NOT requested. Set imageUrl and videoUrl to null.`
  }
  
  Return the response **strictly in valid JSON** format with the following structure:
  {
    "questions": [${structure}]
  }
  
  IMPORTANT:
  1. Include exactly ${maxQuestions} questions in the "questions" array.
  2. Ensure valid JSON only (no markdown, no text outside JSON).
  `;
  }

  // "examId": "{{examId}}",
  // "questionText": "What is 2 + 2?",
  // "questionType": "multiple-choice",
  // "options": ["3", "4", "5", "6"],
  // "correctAnswer": "4",
  // "marks": 5,
  // "difficulty": "easy",
  // "isActive": true
  /**
   * Get system prompt for specific question type
   */
  private getSystemPrompt(questionType: QuestionType): string {
    const prompts: Record<QuestionType, string> = {
      [QuestionType.MCQ]:
        "You are an expert educator creating multiple choice questions. Create clear, unambiguous questions with 4 options where only one is correct. When media is requested, generate topic-relevant image/video URLs that enhance learning.",
      [QuestionType.MCQS]:
        "You are an expert educator creating multiple choice questions. Create clear, unambiguous questions with 4 options where only one is correct. When media is requested, generate topic-relevant image/video URLs that enhance learning.",
      [QuestionType.SUBJECTIVE]:
        "You are an expert educator creating subjective questions. Create open-ended questions that test deep understanding and critical thinking. When media is requested, generate topic-relevant image/video URLs that enhance learning.",
      [QuestionType.FILL_IN_THE_BLANK]:
        "You are an expert educator creating fill-in-the-blank questions. Create questions with clear blanks that test specific knowledge. When media is requested, generate topic-relevant image/video URLs that enhance learning.",
      [QuestionType.TRUE_FALSE]:
        "You are an expert educator creating true/false questions. Create clear statements that can be definitively answered as true or false. When media is requested, generate topic-relevant image/video URLs that enhance learning.",
      [QuestionType.SHORT_ANSWER]:
        "You are an expert educator creating short answer questions. Create questions that require brief, focused responses. When media is requested, generate topic-relevant image/video URLs that enhance learning.",
      [QuestionType.LONG_ANSWER]:
        "You are an expert educator creating long answer questions. Create questions that require detailed, comprehensive responses. When media is requested, generate topic-relevant image/video URLs that enhance learning.",
      [QuestionType.OPEN]:
        "You are an expert educator creating open-ended questions. Create questions that encourage critical thinking and detailed responses. When media is requested, generate topic-relevant image/video URLs that enhance learning.",
      [QuestionType.POLL]:
        "You are an expert educator creating poll questions. Create engaging questions with multiple options for audience participation. When media is requested, generate topic-relevant image/video URLs that enhance learning.",
      [QuestionType.MATCHING]:
        "You are an expert educator creating matching questions. Create pairs of related items that students need to match correctly. When media is requested, generate topic-relevant image/video URLs that enhance learning.",
      [QuestionType.BRAINSTORMING]:
        "You are an expert educator creating brainstorming questions. Create open-ended questions that encourage creative thinking and idea generation. When media is requested, generate topic-relevant image/video URLs that enhance learning.",
    };

    return prompts[questionType] || prompts[QuestionType.SUBJECTIVE];
  }

  /**
   * Get default prompt for question type
   */
  private getDefaultPrompt(questionType: QuestionType): string {
    const prompts: Record<QuestionType, string> = {
      [QuestionType.MCQ]:
        "Create multiple choice questions that test key concepts and understanding.",
      [QuestionType.MCQS]:
        "Create multiple choice questions that test key concepts and understanding.",
      [QuestionType.SUBJECTIVE]:
        "Create subjective questions that require detailed explanations and analysis.",
       [QuestionType.FILL_IN_THE_BLANK]:
        "Create fill-in-the-blank questions that test specific facts and concepts.",
      [QuestionType.TRUE_FALSE]:
        "Create true/false questions that test factual knowledge and understanding.",
      [QuestionType.SHORT_ANSWER]:
        "Create short answer questions that test concise knowledge and understanding.",
      [QuestionType.LONG_ANSWER]:
        "Create long answer questions that test comprehensive understanding and analysis.",
      [QuestionType.OPEN]:
        "Create open-ended questions that encourage critical thinking and analysis.",
      [QuestionType.POLL]:
        "Create poll questions that engage the audience and gather opinions.",
      [QuestionType.MATCHING]:
        "Create matching questions that test knowledge of relationships between concepts.",
      [QuestionType.BRAINSTORMING]:
        "Create brainstorming questions that encourage creative thinking and idea generation.",
    };

    return prompts[questionType] || prompts[QuestionType.SUBJECTIVE];
  }

  /**
   * Parse questions from OpenAI response
   */
  private parseQuestionsFromResponse(
    response: any,
    questionType: QuestionType
  ): GeneratedQuestion[] {
    try {
      // Handle different response formats
      let questions = [];

      if (response.questions && Array.isArray(response.questions)) {
        questions = response.questions;
        console.log(
          `📊 Found ${questions.length} questions in response.questions array`
        );
      } else if (response.question && !Array.isArray(response.question)) {
        // Single question response
        questions = [response.question];
        console.log(`📊 Found 1 single question in response.question`);
      } else if (Array.isArray(response)) {
        // Direct array response
        questions = response;
        console.log(`📊 Found ${questions.length} questions in direct array`);
      } else {
        console.error("Unexpected response format:", response);
        return [];
      }

      console.log(
        `📊 Processing ${questions.length} raw questions before mapping...`
      );

      const mappedQuestions = questions.map((q: any, index: number) => {
        // Map question type from response format to enum format
        let mappedType = (q.questionType || questionType).toLowerCase();

        // Convert snake_case to camelCase for enum compatibility
        const typeMapping: Record<string, string> = {
          true_false: "trueFalse",
          short_answer: "shortAnswer",
          long_answer: "longAnswer",
          fill_in_the_blank: "fillInTheBlank",
          fill_blanks: "fillBlanks",
          mcq: "mcq",
          mcqs: "mcqs",
          poll: "poll",
          subjective: "subjective",
          open: "open",
          matching: "matching",
          brainstorming: "brainstorming",
        };

        mappedType = typeMapping[mappedType] || mappedType;

        // Extract question text
        const questionText = q.questionText || q.question || "";

        // Extract answer with multiple fallbacks
        let answerText = q.correctAnswer || q.answer || q.correct_answer || "";

        // For true/false questions, ensure boolean or string conversion
        if (mappedType === "trueFalse" || mappedType === "true_false") {
          if (typeof answerText === "boolean") {
            answerText = answerText.toString();
          } else if (
            !answerText ||
            (answerText !== "true" && answerText !== "false")
          ) {
            // If answer is missing or invalid for true/false, try to infer or warn
            console.warn(
              `⚠️ Question #${
                index + 1
              } (True/False) has invalid answer: "${answerText}"`
            );
          }
        }

        // Extract explanation with multiple fallbacks
        const explanation = q.explanation || q.reason || q.details || undefined;

        // Log any missing critical fields
        if (!questionText) {
          console.warn(
            `⚠️ Question #${index + 1} is missing questionText/question field`
          );
        }
        if (
          !answerText &&
          mappedType !== "subjective" &&
          mappedType !== "open"
        ) {
          console.warn(
            `⚠️ Question #${
              index + 1
            } (${mappedType}) is missing correctAnswer/answer field. Raw question:`,
            JSON.stringify(q, null, 2).substring(0, 200)
          );
        }

        return {
          id: `q_${Date.now()}_${index}`,
          type: mappedType as QuestionType,
          question: questionText,
          options: q.options || [],
          answer: answerText,
          marks: q.marks || 5,
          explanation: explanation,
          difficulty: q.difficulty || "medium",
          context: "",
          imageUrl: q.imageUrl || undefined,
          videoUrl: q.videoUrl || undefined,
          metadata: {
            confidence: this.config.openai.temperature ?? 0.6,
            source: "openai",
          },
        };
      });

      console.log(`📊 Successfully mapped ${mappedQuestions.length} questions`);
      return mappedQuestions;
    } catch (error: any) {
      console.error("Error parsing questions from response:", error);
      console.error("Response was:", response);
      return [];
    }
  }

  /**
   * Count questions by type
   */
  private countQuestionsByType(questions: GeneratedQuestion[]): {
    [key in QuestionType]: number;
  } {
    const counts = {} as { [key in QuestionType]: number };

    Object.values(QuestionType).forEach((type) => {
      counts[type] = questions.filter((q) => q.type === type).length;
    });

    return counts;
  }

  /**
   * Count questions by difficulty
   */
  private countQuestionsByDifficulty(questions: GeneratedQuestion[]): {
    easy: number;
    medium: number;
    hard: number;
  } {
    return {
      easy: questions.filter((q) => q.difficulty === "easy").length,
      medium: questions.filter((q) => q.difficulty === "medium").length,
      hard: questions.filter((q) => q.difficulty === "hard").length,
    };
  }

  /**
   * Create streaming chunk
   */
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

  /**
   * Clean up embeddings for a file
   */
  async cleanupFileEmbeddings(fileId: string): Promise<void> {
    try {
      await this.vectorStore.deleteFileEmbeddings(fileId);
    } catch (error: any) {
      console.error("Error cleaning up embeddings:", error);
    }
  }

  /**
   * Get vector store statistics
   */
  async getVectorStoreStats(): Promise<any> {
    try {
      return await this.vectorStore.getStats();
    } catch (error: any) {
      console.error("Error getting vector store stats:", error);
      return null;
    }
  }

  /**
   * Extract requested question type counts and total marks from user prompt
   */

  private extractQuestionPlan(userPrompt: string): {
    types: Record<string, number>;
    totalMarks?: number;
    totalQuestions?: number;
  } {
    const plan: Record<string, number> = {};
    const text = userPrompt.toLowerCase();

    // Detect patterns like "5 mcq", "5 true/false", etc.
    const regexPatterns: Record<string, RegExp> = {
      mcq: /(\d+)\s*(?:mcq|multiple\s*choice)/,
      true_false: /(\d+)\s*(?:true.?false|true\/false|tf)/,
      fill_in_the_blank: /(\d+)\s*(?:fill.?in.?the.?blank|fill.?blank|blank)/,
      short_answer: /(\d+)\s*(?:short.?answer|short.?question)/,
      long_answer: /(\d+)\s*(?:long.?answer|essay|detailed.?question)/,
    };

    for (const [type, pattern] of Object.entries(regexPatterns)) {
      const match = text.match(pattern);
      if (match) {
        plan[type] = parseInt(match[1]);
      }
    }

    // 🔍 Improved total question detection
    const totalQuestionsMatch =
      text.match(/total\s*(?:of)?\s*(\d+)\s*questions?/) ||
      text.match(/generate\s*(\d+)\s*questions?/) ||
      text.match(/create\s*(\d+)\s*questions?/);

    const totalQuestions = totalQuestionsMatch
      ? parseInt(totalQuestionsMatch[1])
      : Object.values(plan).reduce((a, b) => a + b, 0);

    // Detect total marks
    const totalMarksMatch = text.match(/total\s*marks?\s*(is|=)?\s*(\d+)/);
    const totalMarks = totalMarksMatch ? parseInt(totalMarksMatch[2]) : 50;

    // ✅ If user only said "generate 5 questions" (no types),
    // distribute evenly among 5 supported types
    if (Object.keys(plan).length === 0 && totalQuestions > 0) {
      const perType = Math.max(1, Math.floor(totalQuestions / 5));
      plan["mcq"] = perType;
      plan["true_false"] = perType;
      plan["fill_in_the_blank"] = perType;
      plan["short_answer"] = perType;
      plan["long_answer"] = perType;
    }

    return { types: plan, totalMarks, totalQuestions };
  }

  private extractQuestionPlanOld(userPrompt: string): {
    types: Record<string, number>;
    totalMarks?: number;
    totalQuestions?: number;
  } {
    const plan: Record<string, number> = {};
    const text = userPrompt.toLowerCase();

    // Detect patterns like "5 mcq", "5 true/false", "5 short", etc.
    const regexPatterns: Record<string, RegExp> = {
      mcq: /(\d+)\s*(?:mcq|multiple\s*choice)/,
      true_false: /(\d+)\s*(?:true.?false|true\/false|tf)/,
      fill_in_the_blank: /(\d+)\s*(?:fill.?in.?the.?blank|fill.?blank|blank)/,
      short_answer: /(\d+)\s*(?:short.?answer|short.?question)/,
      long_answer: /(\d+)\s*(?:long.?answer|essay|detailed.?question)/,
    };

    for (const [type, pattern] of Object.entries(regexPatterns)) {
      const match = text.match(pattern);
      if (match) {
        plan[type] = parseInt(match[1]);
      }
    }

    // Detect total question count
    const totalQuestionsMatch = text.match(/total\s*of\s*(\d+)\s*questions?/);
    const totalQuestions = totalQuestionsMatch
      ? parseInt(totalQuestionsMatch[1])
      : Object.values(plan).reduce((a, b) => a + b, 0);

    // Detect total marks
    const totalMarksMatch = text.match(/total\s*marks?\s*(is|=)?\s*(\d+)/);
    const totalMarks = totalMarksMatch ? parseInt(totalMarksMatch[2]) : 50;

    return { types: plan, totalMarks, totalQuestions };
  }
}

// Export singleton instance
export const smartQuestionService = new SmartQuestionService();
