import {
  GeneratedQuestion,
  ExamAnalysisReport,
} from "../types/smartQuestion.types";

/**
 * Build a prompt for exam difficulty analysis
 */
export function buildAnalysisPrompt(
  questions: GeneratedQuestion[],
  documentContext: string,
  gradeLevel?: string,
  examDuration?: number,
  applyRecommendations?: boolean
): string {
  const totalMarks = questions.reduce((sum, q) => sum + (q.marks || 0), 0);
  const questionSummary = questions
    .map(
      (q, idx) =>
        `Q${idx + 1}: [${q.type}] ${q.question.substring(0, 80)}... (${
          q.marks || 0
        } marks, ${q.difficulty})`
    )
    .join("\n");

  const basePrompt = `You are an Expert in Exam Difficulty Analysis and Educational Assessment Design.

**TASK**: ${
    applyRecommendations
      ? "Apply the recommendations you previously provided and regenerate the exam questions accordingly."
      : "Analyze the difficulty and quality of the provided exam questions."
  }

**CONTEXT**:
- Subject/Topic: Based on the document content provided via file_search
- Grade Level: ${gradeLevel || "Not specified"}
- Exam Duration: ${examDuration || "Not specified"} minutes
- Total Questions: ${questions.length}
- Total Marks: ${totalMarks}

**CURRENT QUESTIONS**:
${questionSummary}

${
  !applyRecommendations
    ? `
**YOUR ANALYSIS SHOULD INCLUDE**:

1. **Overall Difficulty Rating**: Classify as Easy, Medium, or High
   - Consider the grade level and question complexity
   - Evaluate if questions match the intended learning outcomes

2. **Difficulty Breakdown**: Categorize each question as:
   - ✅ **Suitable**: Appropriate for the grade level
   - 🔺 **Advanced**: Too challenging (may frustrate students)
   - 🔹 **Easy**: Too basic (may not effectively test understanding)

3. **Question-by-Question Analysis**: For each question, provide:
   - Question number and type
   - Difficulty category (suitable/advanced/easy)
   - Any issues (e.g., "Too complex for Grade 2", "Requires advanced reasoning")
   - Suggestions for improvement

4. **Key Observations**:
   - Topic balance and coverage gaps
   - Question type distribution
   - Marks allocation appropriateness
   - Time management concerns

5. **Recommendations**: Provide actionable suggestions such as:
   - Replace specific questions (mention Q7, Q12, etc.) with medium-difficulty alternatives
   - Adjust exam duration (e.g., extend to 60 minutes)
   - Add questions from underrepresented topics/chapters
   - Remove questions that are too easy or too advanced

**OUTPUT FORMAT** (MUST BE VALID JSON):
\`\`\`json
{
  "overallDifficulty": "High",
  "difficultyBreakdown": {
    "suitable": 60,
    "advanced": 25,
    "easy": 15
  },
  "questionAnalysis": [
    {
      "questionId": "q_1234_0",
      "questionNumber": 1,
      "questionType": "mcq",
      "difficulty": "easy",
      "marks": 10,
      "category": "suitable",
      "issue": null,
      "suggestion": null
    },
    {
      "questionId": "q_1234_1",
      "questionNumber": 2,
      "questionType": "longAnswer",
      "difficulty": "hard",
      "marks": 15,
      "category": "advanced",
      "issue": "Too complex for Grade 9 students - requires university-level analysis",
      "suggestion": "Replace with a medium-difficulty question focusing on application rather than deep analysis"
    }
  ],
  "observations": [
    "60% of questions are suitable for the intended grade level",
    "25% are advanced (may be too challenging for Grade 9 students)",
    "15% are very easy (might not effectively test understanding)",
    "Topic coverage is unbalanced - Motion chapter is underrepresented"
  ],
  "recommendations": [
    {
      "type": "replace",
      "priority": "high",
      "description": "Replace 2 advanced questions (Q7, Q12) with medium-difficulty ones",
      "details": {
        "questionIds": ["q_1234_6", "q_1234_11"],
        "newDifficulty": "medium"
      }
    },
    {
      "type": "extend_duration",
      "priority": "medium",
      "description": "Extend exam duration to 60 minutes",
      "details": {
        "newDuration": 60
      }
    },
    {
      "type": "add",
      "priority": "medium",
      "description": "Add 2-3 questions from Chapter 3 (Motion) for better coverage",
      "details": {
        "topicsToAdd": ["Chapter 3: Motion"]
      }
    }
  ],
  "examInfo": {
    "title": "Physics - Forces & Motion",
    "duration": ${examDuration || 45},
    "totalQuestions": ${questions.length},
    "totalMarks": ${totalMarks},
    "gradeLevel": "${gradeLevel || "Not specified"}"
  }
}
\`\`\`

**CRITICAL INSTRUCTIONS**:
- Return ONLY valid JSON, no markdown, no explanatory text
- Use the exact question IDs from the provided questions
- Be specific in recommendations (mention exact question numbers)
- Consider the document context when evaluating topic coverage
- Percentages in difficultyBreakdown must sum to 100
`
    : `
**YOUR TASK**: Apply Recommendations and Regenerate Questions

Based on your previous analysis, you recommended:
1. Replacing advanced questions with medium-difficulty ones
2. Possibly extending exam duration
3. Adding questions from underrepresented topics

**NOW**:
1. Generate a NEW set of questions that addresses ALL the recommendations
2. Ensure the new questions:
   - Have better difficulty balance (more suitable questions, fewer advanced/easy)
   - Cover topics that were underrepresented
   - Are appropriate for ${gradeLevel || "the grade level"}
   - Total marks remain ${totalMarks}

**OUTPUT FORMAT** (MUST BE VALID JSON):
\`\`\`json
{
  "questions": [
    {
      "questionNumber": "1",
      "questionType": "mcq",
      "questionText": "...",
      "options": ["A", "B", "C", "D"],
      "correctAnswer": "A",
      "marks": 10,
      "difficulty": "medium",
      "explanation": "..."
    }
  ],
  "changesApplied": [
    "Replaced Q7 and Q12 with medium-difficulty questions",
    "Added 2 questions from Chapter 3 (Motion)",
    "Improved difficulty balance: 70% suitable, 20% medium-advanced, 10% easy"
  ],
  "newDifficultyBreakdown": {
    "suitable": 70,
    "advanced": 20,
    "easy": 10
  }
}
\`\`\`

**CRITICAL INSTRUCTIONS**:
- Return ONLY valid JSON, no markdown, no explanatory text
- Generate exactly ${questions.length} questions (maintain the same count)
- Total marks must be ${totalMarks}
- Focus on creating balanced, appropriate questions
- Use file_search to find relevant content from the document
`
}

**DOCUMENT CONTEXT**:
Use the file_search tool to access the full document content and ensure questions are grounded in the actual syllabus/curriculum.
`;

  return basePrompt;
}

/**
 * Parse analysis response from OpenAI
 */
export function parseAnalysisResponse(
  responseText: string
): ExamAnalysisReport | null {
  try {
    // Remove markdown code blocks if present
    let cleaned = responseText.trim();
    if (cleaned.startsWith("```json")) {
      cleaned = cleaned.replace(/^```json\s*/, "").replace(/```\s*$/, "");
    } else if (cleaned.startsWith("```")) {
      cleaned = cleaned.replace(/^```\s*/, "").replace(/```\s*$/, "");
    }

    // Find JSON object
    const jsonStart = cleaned.indexOf("{");
    const jsonEnd = cleaned.lastIndexOf("}");
    if (jsonStart !== -1 && jsonEnd !== -1) {
      cleaned = cleaned.substring(jsonStart, jsonEnd + 1);
    }

    const parsed = JSON.parse(cleaned);

    // Validate structure
    if (
      !parsed.overallDifficulty ||
      !parsed.difficultyBreakdown ||
      !parsed.questionAnalysis ||
      !parsed.recommendations ||
      !parsed.examInfo
    ) {
      console.error("❌ [ANALYSIS] Invalid analysis structure:", {
        hasOverallDifficulty: !!parsed.overallDifficulty,
        hasDifficultyBreakdown: !!parsed.difficultyBreakdown,
        hasQuestionAnalysis: !!parsed.questionAnalysis,
        hasRecommendations: !!parsed.recommendations,
        hasExamInfo: !!parsed.examInfo,
      });
      return null;
    }

    return parsed as ExamAnalysisReport;
  } catch (error: any) {
    console.error("❌ [ANALYSIS] Failed to parse analysis response:", {
      error: error.message,
      responsePreview: responseText.substring(0, 200),
    });
    return null;
  }
}
