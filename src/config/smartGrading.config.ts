export function createSmartGradingConfig() {
  return {
    openai: {
      model: process.env.OPENAI_MODEL || "gpt-4o", // Use gpt-4o for grading accuracy
      temperature: parseFloat(process.env.OPENAI_GRADING_TEMPERATURE || "0.2"), // Lower temperature for consistency
      maxTokens: parseInt(process.env.OPENAI_MAX_TOKENS || "4000"),
      maxCompletionTokens: parseInt(
        process.env.OPENAI_MAX_COMPLETION_TOKENS ||
          process.env.OPENAI_GRADING_MAX_TOKENS ||
          "2000"
      ),
    },
    grading: {
      maxRetries: parseInt(process.env.GRADING_MAX_RETRIES || "3"),
      retryDelay: parseInt(process.env.GRADING_RETRY_DELAY || "1000"), // milliseconds
      timeout: parseInt(process.env.GRADING_TIMEOUT || "30000"), // milliseconds
      enableAutoGrading: process.env.ENABLE_AUTO_GRADING !== "false",
      // Question type specific settings
      mcqAutoGrade: true, // MCQs don't need AI
      trueFalseAutoGrade: true, // True/False don't need AI
      fillBlankUseAI: true, // Fill in blanks can use semantic similarity
      shortAnswerUseAI: true,
      longAnswerUseAI: true,
    },
    sourceContent: {
      maxContextLength: parseInt(
        process.env.GRADING_MAX_CONTEXT_LENGTH || "50000"
      ), // characters
      extractRelevantOnly: process.env.EXTRACT_RELEVANT_CONTENT !== "false", // Extract relevant excerpts vs full content
    },
  };
}

export type SmartGradingConfig = ReturnType<typeof createSmartGradingConfig>;
