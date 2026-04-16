import OpenAI from "openai";
import { createSmartGradingConfig } from "../config/smartGrading.config";
import {
  GradingRequest,
  GradingResponse,
  QuestionGradingResult,
  AttemptGradingRequest,
  AttemptGradingResult,
  AttemptGradingResponse,
  GradingFeedback,
} from "../types/smartGrading.types";
import { storageApiService } from "./storageApi.service";

// Real OpenAI Setup
export const openai = new OpenAI({
  apiKey: process.env.OPENAI_API_KEY,
});

export class SmartGradingService {
  private config: ReturnType<typeof createSmartGradingConfig>;
  private authToken: string | undefined;

  constructor() {
    this.config = createSmartGradingConfig();
  }

  /**
   * Set authentication token for storage API calls
   */
  setAuthToken(token: string): void {
    this.authToken = token;
    storageApiService.setAuthToken(token);
  }

  /**
   * Clear authentication token
   */
  clearAuthToken(): void {
    this.authToken = undefined;
    storageApiService.clearAuthToken();
  }

  /**
   * Grade a single question-answer pair
   */
  async gradeStudentAnswer(
    request: GradingRequest,
    authToken?: string
  ): Promise<GradingResponse> {
    try {
      console.log(
        `📝 Grading question ${request.questionId}, type: ${request.questionType}`
      );

      // Set auth token if provided
      if (authToken) {
        this.setAuthToken(authToken);
      }

      // Auto-grade MCQs and True/False without AI (require correctAnswer)
      if (
        (request.questionType === "MCQs" ||
          request.questionType === "True/False") &&
        request.correctAnswer
      ) {
        return this.autoGradeObjectiveQuestion(request);
      }

      // Use AI for subjective questions (Short/Long Answers without correctAnswer)
      if (
        request.questionType === "Short Answers" ||
        request.questionType === "Long Answers" ||
        request.questionType === "Fill in the Blanks"
      ) {
        return await this.aiGradeSubjectiveQuestion(request);
      }

      throw new Error(`Unsupported question type: ${request.questionType}`);
    } catch (error: any) {
      console.error("Error grading student answer:", error);
      return {
        success: false,
        message: `Failed to grade answer: ${error.message}`,
        error: error.message,
      };
    }
  }

  /**
   * Auto-grade objective questions (MCQs, True/False) without AI
   */
  private autoGradeObjectiveQuestion(request: GradingRequest): GradingResponse {
    if (!request.correctAnswer) {
      throw new Error(
        "correctAnswer is required for objective questions (MCQs/True-False)"
      );
    }

    const studentAnswer = Array.isArray(request.studentAnswer)
      ? request.studentAnswer
      : [request.studentAnswer];
    const correctAnswer = Array.isArray(request.correctAnswer)
      ? request.correctAnswer
      : [request.correctAnswer];

    // Normalize for comparison
    const normalizeAnswer = (ans: any): string => {
      if (typeof ans === "string") {
        return ans.trim().toLowerCase();
      }
      return String(ans).trim().toLowerCase();
    };

    const normalizedStudent = studentAnswer
      .map(normalizeAnswer)
      .sort()
      .join(",");
    const normalizedCorrect = correctAnswer
      .map(normalizeAnswer)
      .sort()
      .join(",");

    const isCorrect = normalizedStudent === normalizedCorrect;
    const marksObtained = isCorrect ? request.maxMarks : 0;

    const result: QuestionGradingResult = {
      questionId: request.questionId,
      marksObtained,
      maxMarks: request.maxMarks,
      isCorrect,
      feedback: isCorrect
        ? "Correct answer. Well done!"
        : "Incorrect answer. Please review the correct answer.",
      gradingNotes: isCorrect
        ? "Auto-graded: Exact match with correct answer"
        : "Auto-graded: Answer does not match correct answer",
      confidence: 1.0,
    };

    return {
      success: true,
      message: "Question graded successfully",
      data: result,
    };
  }

  /**
   * Grade subjective questions using AI
   */
  private async aiGradeSubjectiveQuestion(
    request: GradingRequest
  ): Promise<GradingResponse> {
    const MAX_ATTEMPTS = this.config.grading.maxRetries;

    // Extract file content if fileIds provided
    let extractedFileContent = "";
    if (request.fileIds && request.fileIds.length > 0) {
      try {
        extractedFileContent = await this.extractContentFromFiles(
          request.fileIds
        );
        console.log(
          `📄 Extracted ${extractedFileContent.length} characters from ${request.fileIds.length} file(s)`
        );
      } catch (error: any) {
        console.warn(
          `⚠️ Failed to extract file content: ${error.message}. Will use sourceContent fallback if available.`
        );
        // Continue with sourceContent fallback or empty
      }
    }

    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      try {
        console.log(`🤖 AI Grading attempt ${attempt}/${MAX_ATTEMPTS}`);

        const prompt = this.buildGradingPrompt(
          request,
          extractedFileContent || request.sourceContent
        );
        const response = await this.callOpenAI(prompt, request.questionType);

        const gradingResult = this.parseGradingResponse(response, request);

        // Validate marks are within range
        if (
          gradingResult.marksObtained < 0 ||
          gradingResult.marksObtained > request.maxMarks
        ) {
          console.warn(
            `⚠️ Marks out of range: ${gradingResult.marksObtained}, clamping to [0, ${request.maxMarks}]`
          );
          gradingResult.marksObtained = Math.max(
            0,
            Math.min(gradingResult.marksObtained, request.maxMarks)
          );
        }

        return {
          success: true,
          message: "Question graded successfully",
          data: {
            questionId: request.questionId,
            marksObtained: gradingResult.marksObtained,
            maxMarks: request.maxMarks,
            isCorrect: gradingResult.isCorrect,
            feedback: gradingResult.feedback,
            gradingNotes: gradingResult.gradingNotes,
          },
        };
      } catch (error: any) {
        console.error(`❌ Error on attempt ${attempt}:`, error.message);

        if (attempt < MAX_ATTEMPTS) {
          console.log(`🔄 Retrying (${attempt + 1}/${MAX_ATTEMPTS})...`);
          await new Promise((resolve) =>
            setTimeout(resolve, this.config.grading.retryDelay)
          );
          continue;
        }

        throw error;
      }
    }

    throw new Error("Failed to grade after all retry attempts");
  }

  /**
   * Extract content from multiple files
   */
  private async extractContentFromFiles(fileIds: string[]): Promise<string> {
    try {
      const fileContents: string[] = [];

      for (const fileId of fileIds) {
        try {
          const fileContent = await storageApiService.extractFileContent(
            fileId
          );
          fileContents.push(
            `\n--- File: ${fileContent.fileName} ---\n${fileContent.content}`
          );
        } catch (error: any) {
          console.warn(
            `⚠️ Failed to extract content from file ${fileId}: ${error.message}`
          );
          // Continue with other files
        }
      }

      const combinedContent = fileContents.join("\n\n");

      // Limit total content length
      const maxLength = this.config.sourceContent.maxContextLength;
      if (combinedContent.length > maxLength) {
        console.warn(
          `⚠️ File content too long (${combinedContent.length} chars), truncating to ${maxLength}`
        );
        return (
          combinedContent.substring(0, maxLength) +
          "\n\n[... content truncated ...]"
        );
      }

      return combinedContent;
    } catch (error: any) {
      console.error("Error extracting content from files:", error);
      throw new Error(`Failed to extract file content: ${error.message}`);
    }
  }

  /**
   * Extract fileId from filePath (S3 path)
   * Note: This is a helper - filePath format may vary
   */
  private extractFileIdFromPath(filePath: string): string | null {
    // If filePath is already a fileId (simple string, no slashes), return it
    if (!filePath.includes("/") && filePath.length > 10) {
      return filePath;
    }

    // Try to extract fileId from S3 path patterns
    // Common patterns:
    // - tenant/date/filename_id.ext
    // - upload/date/filename_id.ext
    const parts = filePath.split("/");
    const filename = parts[parts.length - 1];

    // If filename contains an underscore-separated ID, try to extract it
    // This is a best-effort approach - may need adjustment based on actual filePath format
    console.warn(
      `⚠️ FilePath format may not directly map to fileId: ${filePath}. Consider using fileIds directly.`
    );

    return null; // Return null to indicate we need fileId directly
  }

  /**
   * Build grading prompt for subjective questions without correctAnswer
   * AI analyzes files first, then evaluates student answer
   */
  private buildSubjectiveGradingPrompt(
    request: GradingRequest,
    fileContent: string,
    studentAnswerDisplay: string
  ): string {
    const truncatedContent =
      fileContent.length > this.config.sourceContent.maxContextLength
        ? fileContent.substring(0, this.config.sourceContent.maxContextLength) +
          "\n\n[... content truncated for length ...]"
        : fileContent;

    return `You are an expert academic grader. Follow this two-step process to evaluate the student's answer:

### STEP 1: ANALYZE SOURCE MATERIALS
Review the following source files and extract key concepts, facts, and information:

${truncatedContent}

### STEP 2: EVALUATE STUDENT ANSWER
Now evaluate the student's answer to the question based on your understanding from Step 1:

### 📝 QUESTION
${request.questionText}

### 📄 STUDENT ANSWER
${studentAnswerDisplay}

### 📊 GRADING CRITERIA
- **Maximum Marks**: ${request.maxMarks}
- **Question Type**: ${request.questionType}
- **Difficulty**: ${request.difficulty || "Medium"}

### 🎯 EVALUATION GUIDELINES
Based on your analysis of the source materials in Step 1, evaluate:

1. **Understanding of Key Concepts**: Does the student demonstrate understanding of the main concepts from the source material?
2. **Factual Accuracy**: Are the facts stated correctly according to the source material?
3. **Completeness**: Are all important points covered? (especially important for ${
      request.questionType === "Long Answers" ? "long" : "short"
    } answers)
4. **Clarity & Coherence**: Is the answer well-explained and logically organized?
5. **Relevance**: Does the answer directly address the question using information from the source material?

### 📋 MARKS DISTRIBUTION GUIDE
- **0 marks**: No answer, completely irrelevant, or demonstrates no understanding of source material
- **1-${Math.floor(
      request.maxMarks * 0.4
    )} marks**: Shows some understanding but major gaps, incorrect facts, or missing key points
- **${Math.floor(request.maxMarks * 0.4) + 1}-${Math.floor(
      request.maxMarks * 0.7
    )} marks**: Good understanding, mostly correct facts, covers most key points with minor gaps
- **${Math.floor(request.maxMarks * 0.7) + 1}-${
      request.maxMarks
    } marks**: Excellent understanding, all facts correct, comprehensive coverage of key points, well-explained

### 📤 OUTPUT FORMAT (Strict JSON)
Return ONLY valid JSON in this format:

{
  "marksObtained": <number between 0 and ${request.maxMarks}>,
  "isCorrect": <boolean - true if answer demonstrates full understanding and gets full marks>,
  "feedback": "<string - constructive feedback for the student (2-4 sentences). Reference specific aspects of their answer and what they did well or need to improve based on the source material>",
  "gradingNotes": "<string - brief explanation of marks awarded (1-2 sentences), mentioning key points from source material they covered or missed>"
}

### ⚠️ IMPORTANT REQUIREMENTS
- marksObtained must be between 0 and ${request.maxMarks} (inclusive)
- Base your evaluation STRICTLY on the source material provided in Step 1
- Provide constructive, encouraging feedback that references the source material
- Be fair but rigorous - award marks based on demonstrated understanding
- Consider partial credit for partial understanding
- Output must be valid JSON only, no markdown formatting`;
  }

  /**
   * Build grading prompt for AI
   */
  private buildGradingPrompt(
    request: GradingRequest,
    fileContent?: string
  ): string {
    const studentAnswerDisplay = Array.isArray(request.studentAnswer)
      ? request.studentAnswer.join(", ")
      : request.studentAnswer || "(No answer provided)";

    // For subjective questions without correctAnswer, use file-based approach
    const isSubjectiveWithoutAnswer =
      (request.questionType === "Short Answers" ||
        request.questionType === "Long Answers") &&
      !request.correctAnswer;

    if (isSubjectiveWithoutAnswer && fileContent) {
      // Two-step process: Analyze files first, then grade answer
      return this.buildSubjectiveGradingPrompt(
        request,
        fileContent,
        studentAnswerDisplay
      );
    }

    // For questions with correctAnswer or fill-in-the-blank
    const sourceContentSection = fileContent
      ? `\n\n### 📘 SOURCE MATERIAL\n${fileContent.substring(
          0,
          this.config.sourceContent.maxContextLength
        )}`
      : request.sourceContent
      ? `\n\n### 📘 SOURCE MATERIAL\n${request.sourceContent.substring(
          0,
          this.config.sourceContent.maxContextLength
        )}`
      : "";

    const correctAnswerDisplay = request.correctAnswer
      ? Array.isArray(request.correctAnswer)
        ? request.correctAnswer.join(", ")
        : request.correctAnswer
      : "Not provided - evaluate based on source material";

    return `You are an expert academic grader. Your task is to evaluate a student's answer against the correct answer and source material.

### 📝 QUESTION
${request.questionText}

### ✅ CORRECT ANSWER
${correctAnswerDisplay}

${request.explanation ? `### 💡 EXPLANATION\n${request.explanation}` : ""}

### 📄 STUDENT ANSWER
${studentAnswerDisplay}${sourceContentSection}

### 📊 GRADING CRITERIA
- **Maximum Marks**: ${request.maxMarks}
- **Question Type**: ${request.questionType}
- **Difficulty**: ${request.difficulty || "Medium"}

### 🎯 EVALUATION GUIDELINES
Evaluate the student's answer based on:

1. **Accuracy & Correctness**: Does the answer demonstrate understanding of the correct concept?
2. **Completeness**: Are all key points covered? (especially important for ${
      request.questionType === "Long Answers" ? "long" : "short"
    } answers)
3. **Clarity**: Is the answer well-explained and coherent?
4. **Relevance**: Does the answer address the question directly?

### 📋 MARKS DISTRIBUTION GUIDE
- **0 marks**: Completely incorrect, irrelevant, or no answer
- **1-${Math.floor(
      request.maxMarks * 0.4
    )} marks**: Partially correct but major gaps or misunderstandings
- **${Math.floor(request.maxMarks * 0.4) + 1}-${Math.floor(
      request.maxMarks * 0.7
    )} marks**: Mostly correct with minor issues
- **${Math.floor(request.maxMarks * 0.7) + 1}-${
      request.maxMarks
    } marks**: Fully correct, complete, and well-explained

### 📤 OUTPUT FORMAT (Strict JSON)
Return ONLY valid JSON in this format:

{
  "marksObtained": <number between 0 and ${request.maxMarks}>,
  "isCorrect": <boolean - true if answer is fully correct>,
  "feedback": "<string - constructive feedback for the student (2-4 sentences)>",
  "gradingNotes": "<string - brief explanation of marks awarded (1-2 sentences)>"
}

### ⚠️ IMPORTANT REQUIREMENTS
- marksObtained must be between 0 and ${request.maxMarks} (inclusive)
- Provide constructive, encouraging feedback
- Be fair but rigorous in evaluation
- Consider partial credit for partially correct answers
- Output must be valid JSON only, no markdown formatting`;
  }

  /**
   * Call OpenAI API for grading
   */
  private async callOpenAI(
    prompt: string,
    questionType: string
  ): Promise<string> {
    const systemPrompt = `You are an expert academic grader specializing in ${questionType} questions. 
You provide fair, consistent, and constructive grading with detailed feedback. 
You always respond with valid JSON only, no markdown formatting.`;

    const useResponsesAPI = this.config.openai.model === "gpt-5";
    const modelToUse = useResponsesAPI
      ? "gpt-4o"
      : this.config.openai.model || "gpt-4o";

    // Model-specific max completion token limits
    const modelMaxTokens: Record<string, number> = {
      "gpt-4o-mini": 16384,
      "gpt-4o": 16384,
      "gpt-4": 8192,
      "gpt-3.5-turbo": 4096,
    };

    // Get the model's max token limit, default to 16384 if not found
    const modelMaxLimit = modelMaxTokens[modelToUse] || 16384;
    
    // Use the smaller of: config value or model limit
    const maxCompletionTokens = Math.min(
      this.config.openai.maxCompletionTokens,
      modelMaxLimit
    );

    console.log(
      `🤖 Using ${
        useResponsesAPI ? "Responses API" : "Chat Completions"
      } with model: ${modelToUse}, max_completion_tokens: ${maxCompletionTokens} (config: ${this.config.openai.maxCompletionTokens}, model limit: ${modelMaxLimit})`
    );

    let content: string;

    if (useResponsesAPI) {
      const jsonPrompt = `${prompt}\n\nIMPORTANT: You MUST respond with ONLY valid JSON. Do NOT include any markdown formatting, explanations, or text outside the JSON object.`;

      const response = await openai.responses.create({
        model: modelToUse,
        input: [
          {
            role: "system",
            content:
              systemPrompt +
              "\n\nYou must respond with valid JSON only, no markdown formatting.",
          },
          {
            role: "user",
            content: jsonPrompt,
          },
        ],
        max_output_tokens: maxCompletionTokens,
      });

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
      const response = await openai.chat.completions.create({
        model: modelToUse,
        messages: [
          {
            role: "system",
            content: systemPrompt,
          },
          {
            role: "user",
            content: prompt,
          },
        ],
        max_completion_tokens: maxCompletionTokens,
        temperature: this.config.openai.temperature,
        response_format: { type: "json_object" },
      });

      content = response.choices[0]?.message?.content ?? "";
    }

    if (!content) {
      throw new Error("No content received from OpenAI");
    }

    // Clean markdown formatting if present
    let cleanedContent = content.trim();
    if (cleanedContent.startsWith("```json")) {
      cleanedContent = cleanedContent
        .replace(/^```json\s*/i, "")
        .replace(/```\s*$/, "")
        .trim();
    } else if (cleanedContent.startsWith("```")) {
      cleanedContent = cleanedContent
        .replace(/^```\s*/, "")
        .replace(/```\s*$/, "")
        .trim();
    }

    return cleanedContent;
  }

  /**
   * Parse AI response into grading result
   */
  private parseGradingResponse(
    response: string,
    request: GradingRequest
  ): GradingFeedback {
    try {
      const parsed = JSON.parse(response);

      // Validate required fields
      if (typeof parsed.marksObtained !== "number") {
        throw new Error("marksObtained must be a number");
      }
      if (typeof parsed.isCorrect !== "boolean") {
        throw new Error("isCorrect must be a boolean");
      }
      if (typeof parsed.feedback !== "string") {
        throw new Error("feedback must be a string");
      }

      return {
        marksObtained: Math.round(parsed.marksObtained * 100) / 100, // Round to 2 decimals
        isCorrect: parsed.isCorrect,
        feedback: parsed.feedback || "No feedback provided",
        gradingNotes: parsed.gradingNotes || "",
      };
    } catch (error: any) {
      console.error("Error parsing grading response:", error);
      console.error("Response was:", response);
      throw new Error(`Failed to parse grading response: ${error.message}`);
    }
  }

  /**
   * Generate overall feedback and gap analysis for exam attempt
   */
  private async generateOverallAnalysis(
    request: AttemptGradingRequest,
    results: QuestionGradingResult[],
    totalMarksObtained: number,
    totalMarks: number,
    percentage: number
  ): Promise<{
    overallFeedback: string;
    gapAnalysis: string;
    weakTopics: Array<{ topic: string; performance: number; suggestions: string }>;
  }> {
    try {
      console.log(`🔍 Starting overall analysis generation...`);
      console.log(`📊 Input data:`, {
        totalQuestions: request.questions.length,
        totalResults: results.length,
        topicBreakdownCount: request.topicBreakdown?.length || 0
      });
      
      // Calculate per-topic performance
      const topicPerformance = new Map<string, { obtained: number; total: number; count: number }>();
      
      // Initialize topics from breakdown
      if (request.topicBreakdown) {
        for (const topic of request.topicBreakdown) {
          topicPerformance.set(topic.topic, { obtained: 0, total: 0, count: 0 });
        }
        console.log(`📊 Initialized ${topicPerformance.size} topics from breakdown`);
      } else {
        console.warn(`⚠️ No topicBreakdown provided to generateOverallAnalysis`);
      }
      
      // Map results to topics
      let questionsWithTopics = 0;
      let questionsWithoutTopics = 0;
      
      for (let i = 0; i < request.questions.length; i++) {
        const question = request.questions[i];
        const result = results[i];
        
        if (question.topic) {
          questionsWithTopics++;
          const perf = topicPerformance.get(question.topic);
          if (perf) {
            perf.obtained += result.marksObtained;
            perf.total += result.maxMarks;
            perf.count += 1;
          } else {
            // Topic not in breakdown, add to "Other" or create entry
            const otherPerf = topicPerformance.get("Other") || { obtained: 0, total: 0, count: 0 };
            otherPerf.obtained += result.marksObtained;
            otherPerf.total += result.maxMarks;
            otherPerf.count += 1;
            if (!topicPerformance.has("Other")) {
              topicPerformance.set("Other", otherPerf);
            }
          }
        } else {
          questionsWithoutTopics++;
          // Add to "Other" topic if no topic assigned
          const otherPerf = topicPerformance.get("Other") || { obtained: 0, total: 0, count: 0 };
          otherPerf.obtained += result.marksObtained;
          otherPerf.total += result.maxMarks;
          otherPerf.count += 1;
          if (!topicPerformance.has("Other")) {
            topicPerformance.set("Other", otherPerf);
          }
        }
      }
      
      console.log(`📊 Topic mapping results:`, {
        questionsWithTopics,
        questionsWithoutTopics,
        topicsFound: Array.from(topicPerformance.entries()).map(([topic, perf]) => ({
          topic,
          count: perf.count,
          obtained: perf.obtained,
          total: perf.total
        }))
      });
      
      // Build topic analysis summary
      const topicSummary = Array.from(topicPerformance.entries())
        .filter(([topic, perf]) => perf.count > 0) // Only include topics with questions
        .map(([topic, perf]) => {
          const topicPercentage = perf.total > 0 ? (perf.obtained / perf.total) * 100 : 0;
          return {
            topic,
            obtained: perf.obtained,
            total: perf.total,
            percentage: Math.round(topicPercentage * 100) / 100,
            questionCount: perf.count
          };
        });
      
      console.log(`📊 Topic summary generated:`, topicSummary);
      
      // Validate that we have topic data before proceeding
      if (topicSummary.length === 0) {
        console.warn(`⚠️ No topics found with questions, cannot generate analysis`);
        return {
          overallFeedback: '',
          gapAnalysis: '',
          weakTopics: []
        };
      }
      
      // Build prompt for AI analysis
      const analysisPrompt = `You are an educational assessment expert. Analyze the following exam attempt and provide comprehensive feedback.

EXAM PERFORMANCE SUMMARY:
- Total Score: ${totalMarksObtained}/${totalMarks} (${percentage.toFixed(2)}%)
- Questions Graded: ${results.length}

TOPIC BREAKDOWN:
${topicSummary.map(t => `- ${t.topic}: ${t.obtained}/${t.total} (${t.percentage}%) - ${t.questionCount} questions`).join('\n')}

DETAILED QUESTION RESULTS:
${results.map((r, idx) => {
  const q = request.questions[idx];
  return `Question ${idx + 1} [${q.topic || 'Unknown'}]:
  - Type: ${q.questionType}
  - Score: ${r.marksObtained}/${r.maxMarks}
  - Correct: ${r.isCorrect ? 'Yes' : 'No'}
  - Feedback: ${r.feedback}`;
}).join('\n\n')}

Please provide your analysis in the following JSON format (return ONLY valid JSON, no markdown formatting):
{
  "overallFeedback": "Comprehensive feedback about the student's overall performance, strengths, and areas for improvement (2-3 paragraphs)",
  "gapAnalysis": "Detailed analysis of learning gaps identified across topics, specific concepts that need reinforcement, and patterns in mistakes (2-3 paragraphs)",
  "weakTopics": [
    {
      "topic": "topic name",
      "performance": performance percentage as number,
      "suggestions": "Specific, actionable suggestions for improvement in this topic"
    }
  ]
}

IMPORTANT: 
- Include all topics in weakTopics array, ordered from weakest to strongest performance
- Make suggestions specific and actionable
- Be constructive and encouraging in tone
- Return ONLY the JSON object, no other text`;

      console.log('🔍 Generating overall analysis with AI...');
      console.log(`📊 Prompt length: ${analysisPrompt.length} characters`);
      
      const response = await this.callOpenAI(analysisPrompt, 'Exam Analysis');
      
      console.log(`📊 AI response received, length: ${response.length} characters`);
      
      // Parse AI response - handle potential markdown code blocks
      let cleanedResponse = response.trim();
      if (cleanedResponse.startsWith('```json')) {
        cleanedResponse = cleanedResponse.replace(/^```json\s*/, '').replace(/\s*```$/, '');
      } else if (cleanedResponse.startsWith('```')) {
        cleanedResponse = cleanedResponse.replace(/^```\s*/, '').replace(/\s*```$/, '');
      }
      
      let parsed;
      try {
        parsed = JSON.parse(cleanedResponse);
        console.log(`✅ Successfully parsed AI response`);
      } catch (parseError: any) {
        console.error(`❌ Failed to parse AI response as JSON:`, {
          error: parseError.message,
          responsePreview: cleanedResponse.substring(0, 200)
        });
        throw new Error(`Failed to parse AI analysis response: ${parseError.message}`);
      }
      
      const result = {
        overallFeedback: parsed.overallFeedback || '',
        gapAnalysis: parsed.gapAnalysis || '',
        weakTopics: parsed.weakTopics || []
      };
      
      console.log(`✅ Analysis result generated:`, {
        overallFeedbackLength: result.overallFeedback.length,
        gapAnalysisLength: result.gapAnalysis.length,
        weakTopicsCount: result.weakTopics.length
      });
      
      return result;
    } catch (error: any) {
      console.error('❌ Error generating overall analysis:', {
        error: error.message,
        stack: error.stack,
        requestAttemptId: request.attemptId,
        topicBreakdown: request.topicBreakdown
      });
      throw error;
    }
  }

  /**
   * Grade entire exam attempt
   */
  async gradeExamAttempt(
    request: AttemptGradingRequest,
    authToken?: string
  ): Promise<AttemptGradingResponse> {
    try {
      console.log(
        `📝 Grading attempt ${request.attemptId} with ${request.questions.length} questions`
      );

      // Set auth token if provided
      if (authToken) {
        this.setAuthToken(authToken);
      }

      // Extract file content once if fileIds provided (shared across questions)
      let extractedFileContent = "";
      if (request.fileIds && request.fileIds.length > 0) {
        try {
          extractedFileContent = await this.extractContentFromFiles(
            request.fileIds
          );
          console.log(
            `📄 Extracted ${extractedFileContent.length} characters from ${request.fileIds.length} file(s) for attempt grading`
          );
        } catch (error: any) {
          console.warn(
            `⚠️ Failed to extract file content: ${error.message}. Will use sourceContent fallback if available.`
          );
        }
      }

      const results: QuestionGradingResult[] = [];
      let totalMarksObtained = 0;
      let totalMarks = 0;

      // Grade each question independently
      for (const question of request.questions) {
        totalMarks += question.maxMarks;

        const gradingRequest: GradingRequest = {
          questionId: question.questionId,
          questionText: question.questionText,
          correctAnswer: question.correctAnswer, // May be undefined for subjective questions
          explanation: question.explanation,
          studentAnswer: question.studentAnswer,
          questionType: question.questionType as any,
          maxMarks: question.maxMarks,
          difficulty: question.difficulty as any,
          // Pass fileIds if available (for subjective questions)
          fileIds: request.fileIds,
          filePaths: request.filePaths,
          // Pass extracted content as fallback
          sourceContent: extractedFileContent || request.sourceContent,
        };

        const result = await this.gradeStudentAnswer(gradingRequest);

        if (result.success && result.data) {
          results.push(result.data);
          totalMarksObtained += result.data.marksObtained;
        } else {
          // If grading fails for a question, assign 0 marks
          console.warn(
            `⚠️ Failed to grade question ${question.questionId}, assigning 0 marks`
          );
          results.push({
            questionId: question.questionId,
            marksObtained: 0,
            maxMarks: question.maxMarks,
            isCorrect: false,
            feedback: "Grading failed. Please contact your teacher.",
            gradingNotes: "Grading error occurred",
          });
        }
      }

      const percentage =
        totalMarks > 0 ? (totalMarksObtained / totalMarks) * 100 : 0;

      const attemptResult: AttemptGradingResult = {
        attemptId: request.attemptId,
        totalMarksObtained: Math.round(totalMarksObtained * 100) / 100,
        totalMarks,
        percentage: Math.round(percentage * 100) / 100,
        questionsGraded: results.length,
        results,
      };

      // Generate overall feedback and gap analysis if topicBreakdown is provided
      if (request.topicBreakdown && request.topicBreakdown.length > 0) {
        console.log(`📊 Topic breakdown received: ${JSON.stringify(request.topicBreakdown)}`);
        console.log(`📊 Questions with topics: ${request.questions.filter(q => q.topic).length} out of ${request.questions.length}`);
        
        try {
          const analysisResult = await this.generateOverallAnalysis(
            request,
            results,
            totalMarksObtained,
            totalMarks,
            percentage
          );
          
          console.log(`✅ Overall analysis generated successfully`);
          console.log(`📊 Analysis summary:`, {
            hasOverallFeedback: !!analysisResult.overallFeedback,
            hasGapAnalysis: !!analysisResult.gapAnalysis,
            weakTopicsCount: analysisResult.weakTopics?.length || 0
          });
          
          attemptResult.overallFeedback = analysisResult.overallFeedback;
          attemptResult.gapAnalysis = analysisResult.gapAnalysis;
          attemptResult.weakTopics = analysisResult.weakTopics;
        } catch (error: any) {
          console.error(`❌ Failed to generate overall analysis:`, {
            error: error.message,
            stack: error.stack,
            topicBreakdown: request.topicBreakdown,
            questionsWithTopics: request.questions.filter(q => q.topic).length
          });
          // Continue without analysis rather than failing the entire grading
        }
      } else {
        console.warn(`⚠️ No topicBreakdown provided, skipping overall analysis`);
      }

      return {
        success: true,
        message: "Attempt graded successfully",
        data: attemptResult,
      };
    } catch (error: any) {
      console.error("Error grading exam attempt:", error);
      return {
        success: false,
        message: `Failed to grade attempt: ${error.message}`,
        error: error.message,
      };
    }
  }
}

// Export singleton instance
export const smartGradingService = new SmartGradingService();
