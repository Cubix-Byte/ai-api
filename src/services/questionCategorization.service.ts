import OpenAI from "openai";
import {
  QuestionCategorizationRequest,
  QuestionCategorizationResponse,
  TopicBreakdown,
} from "../types/smartQuestion.types";
import { buildCategorizationPrompt } from "../utils/categorizationPromptBuilder";

const openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });

export class QuestionCategorizationService {
  /**
   * Categorize questions by topics using AI and calculate percentage breakdown based on marks
   */
  async categorizeQuestions(
    request: QuestionCategorizationRequest
  ): Promise<QuestionCategorizationResponse> {
    const { questions } = request;

    // Validate input
    if (!questions || questions.length === 0) {
      throw new Error("Questions array is required and cannot be empty");
    }

    // Ensure all questions have marks
    for (const q of questions) {
      if (!q.marks || q.marks <= 0) {
        throw new Error(
          `Question ${q.id} is missing valid marks value (got: ${q.marks})`
        );
      }
    }

    console.error("🔍 [CATEGORIZATION] Starting question categorization:", {
      questionCount: questions.length,
      totalMarks: questions.reduce((sum: number, q) => sum + q.marks, 0),
    });

    // Build prompt for AI
    const prompt = buildCategorizationPrompt(questions);

    console.error("📝 [CATEGORIZATION] Calling OpenAI with prompt...");

    // Call OpenAI API with lower temperature for more consistent results
    const response = await openai.chat.completions.create({
      model: process.env.OPENAI_MODEL || "gpt-4o-mini",
      messages: [
        {
          role: "system",
          content:
            "You are an expert educator who analyzes exam questions and categorizes them by their underlying concepts and subject areas. You use semantic analysis to understand what each question is really testing, not keyword matching. You create general, broad categories (3-5 categories) that help teachers understand curriculum weightage. You must be consistent and deterministic. Always return valid JSON in the exact format specified. Use identical category names (case-sensitive) for questions in the same category.",
        },
        {
          role: "user",
          content: prompt,
        },
      ],
      temperature: 0.1, // Lower temperature for more deterministic results
      response_format: { type: "json_object" },
    });

    const content = response.choices[0]?.message?.content;

    if (!content) {
      throw new Error("No response from OpenAI");
    }

    console.error("✅ [CATEGORIZATION] Received response from OpenAI");

    // Parse AI response
    let parsed: any;
    try {
      parsed = JSON.parse(content);
    } catch (error: any) {
      console.error("❌ [CATEGORIZATION] Failed to parse OpenAI response:", {
        error: error.message,
        content: content.substring(0, 500),
      });
      throw new Error(`Failed to parse AI response: ${error.message}`);
    }

    // Extract categorization array
    const categorization = parsed.categorization || [];

    if (!Array.isArray(categorization) || categorization.length === 0) {
      throw new Error(
        "Invalid AI response: missing or empty categorization array"
      );
    }

    console.error("📊 [CATEGORIZATION] Parsed categorization:", {
      count: categorization.length,
      topics: [...new Set(categorization.map((c: any) => c.topic))],
    });

    // Build question ID to marks map for quick lookup
    const questionMarksMap = new Map<string, number>();
    questions.forEach((q: { id: string; marks: number }) => {
      questionMarksMap.set(q.id, q.marks);
    });

    // Group questions by topic and calculate marks
    const topicMap = new Map<
      string,
      { questionCount: number; totalMarks: number; questionIds: string[] }
    >();

    for (const item of categorization) {
      const { questionId, topic } = item;
      const marks = questionMarksMap.get(questionId);

      if (!marks) {
        console.error(
          `⚠️ [CATEGORIZATION] Warning: Question ${questionId} not found in input`
        );
        continue;
      }

      if (!topicMap.has(topic)) {
        topicMap.set(topic, {
          questionCount: 0,
          totalMarks: 0,
          questionIds: [],
        });
      }

      const topicData = topicMap.get(topic)!;
      topicData.questionCount += 1;
      topicData.totalMarks += marks;
      topicData.questionIds.push(questionId);
    }

    // Calculate total marks across all questions
    const totalMarks = questions.reduce((sum: number, q: { marks: number }) => sum + q.marks, 0);
    const totalQuestions = questions.length;

    // Build topic breakdown array with percentages
    let topics: TopicBreakdown[] = [];

    for (const [topic, data] of topicMap.entries()) {
      const percentage = Math.round((data.totalMarks / totalMarks) * 100);

      topics.push({
        topic,
        percentage,
        questionCount: data.questionCount,
        totalMarks: data.totalMarks,
      });
    }

    // Sort topics by percentage (descending)
    topics.sort((a, b) => b.percentage - a.percentage);

    // Enforce topic count constraints: minimum 3, maximum 5 (for general categories)
    const MIN_TOPICS = 3;
    const MAX_TOPICS = 5;

    if (topics.length < MIN_TOPICS) {
      console.error(
        `⚠️ [CATEGORIZATION] Warning: Only ${topics.length} topics identified (minimum is ${MIN_TOPICS}). Returning available topics.`
      );
      // Note: We can't artificially create more topics, so we return what we have
      // The prompt should encourage the AI to create at least 3 general categories
    } else if (topics.length > MAX_TOPICS) {
      console.error(
        `⚠️ [CATEGORIZATION] Limiting topics from ${topics.length} to ${MAX_TOPICS}`
      );

      // Keep top 4 topics, merge the rest into "Other Topics"
      const topTopics = topics.slice(0, MAX_TOPICS - 1);
      const remainingTopics = topics.slice(MAX_TOPICS - 1);

      // Calculate combined data for "Other Topics"
      const otherTopicsData = remainingTopics.reduce(
        (acc: { questionCount: number; totalMarks: number }, t: TopicBreakdown) => ({
          questionCount: acc.questionCount + t.questionCount,
          totalMarks: acc.totalMarks + t.totalMarks,
        }),
        { questionCount: 0, totalMarks: 0 }
      );

      const otherTopicsPercentage = Math.round(
        (otherTopicsData.totalMarks / totalMarks) * 100
      );

      // Add "Other Topics" as the last item
      topTopics.push({
        topic: "Other Topics",
        percentage: otherTopicsPercentage,
        questionCount: otherTopicsData.questionCount,
        totalMarks: otherTopicsData.totalMarks,
      });

      topics = topTopics;
    }

    console.error("✅ [CATEGORIZATION] Categorization complete:", {
      topicCount: topics.length,
      totalMarks,
      totalQuestions,
      topics: topics.map((t) => ({
        topic: t.topic,
        percentage: t.percentage,
        marks: t.totalMarks,
        questions: t.questionCount,
      })),
    });

    return {
      topics,
      totalMarks,
      totalQuestions,
    };
  }
}

export const questionCategorizationService =
  new QuestionCategorizationService();

