/**
 * Build prompt for AI to categorize questions by topics
 */
export function buildCategorizationPrompt(
  questions: Array<{
    id: string;
    type: string;
    question: string;
    marks: number;
    difficulty?: string;
  }>
): string {
  const questionsList = questions
    .map(
      (q, idx) =>
        `${idx + 1}. [ID: ${q.id}] [Type: ${q.type}] [Marks: ${q.marks}] ${
          q.question
        }`
    )
    .join("\n");

  return `You are an expert educator analyzing exam questions to categorize them by their underlying concepts and subject areas. Your goal is to create GENERAL, BROAD categories that help teachers understand the curriculum weightage and topic distribution.

TASK: Analyze the following ${questions.length} questions and categorize each one by its MAIN CONCEPTUAL TOPIC. Focus on WHAT SUBJECT/CONCEPT is being tested, not specific keywords or phrases.

QUESTIONS:
${questionsList}

STEP-BY-STEP CATEGORIZATION PROCESS (FOLLOW EXACTLY):

STEP 1: Semantic Analysis - Understand the Concepts
- Read ALL questions carefully to understand their MEANING and PURPOSE
- Identify the underlying SUBJECT AREA or CONCEPT each question tests
- DO NOT focus on matching keywords or phrases
- Instead, ask: "What fundamental topic or subject domain does this question assess?"
- Examples of good conceptual thinking:
  * Questions about "business planning", "marketing strategy", "market analysis" → "Business Fundamentals"
  * Questions about "financial statements", "accounting", "budgeting" → "Finance and Accounting"
  * Questions about "cell structure", "DNA", "genetics" → "Biology Fundamentals"
  * Questions about "Israa and Miraj", "Prophet's journey", "Taif visit" → "Islamic History"

STEP 2: Create General Topic Categories
- You MUST create 3 to 5 BROAD, GENERAL categories (aim for 4-5 if possible)
- Category names must be:
  * GENERAL and BROAD (e.g., "Business Fundamentals", "Finance", "Marketing", "Biology", "Islamic History")
  * NOT overly specific (avoid: "Business Planning", "Marketing Strategy", "Cell Biology" when broader categories exist)
  * 1-3 words maximum (prefer 1-2 words)
  * Use consistent capitalization (Title Case)
  * Represent major subject areas or conceptual domains
- BAD examples (too specific): "Business Planning", "Marketing Strategy", "Market Segmentation", "Financial Statements"
- GOOD examples (general): "Business Fundamentals", "Marketing", "Finance", "Biology", "History"

STEP 3: Assign Questions to Categories Using Semantic Understanding
- For each question, identify the PRIMARY CONCEPTUAL CATEGORY it belongs to
- Use SEMANTIC ANALYSIS, not keyword matching:
  1. Understand the MEANING: What is the core concept being tested?
  2. Identify the SUBJECT DOMAIN: What broad field does this belong to?
  3. Group by CONCEPTUAL SIMILARITY: Questions testing similar concepts belong together
- DO NOT group questions just because they share keywords
- DO group questions that test the same underlying concept, even if worded differently
- Each question belongs to EXACTLY ONE category
- Use the EXACT category name (case-sensitive) for all questions in that category

STEP 4: Verify Category Count and Distribution
- Count your distinct categories
- You should have 3-5 categories total
- If you have < 3: You may be too broad - consider if you can identify distinct subject areas
- If you have > 5: You may be too specific - merge related categories into broader ones
- Ensure categories are well-distributed (no single category should have >60% of questions unless truly appropriate)

REQUIRED JSON FORMAT (EXACT STRUCTURE):
{
  "categorization": [
    {
      "questionId": "exact_id_from_question_list",
      "topic": "Category Name"
    }
  ]
}

CRITICAL RULES FOR CONSISTENCY:
1. Category names must be IDENTICAL (exact match, case-sensitive) for all questions in the same category
2. Use the EXACT question IDs as provided in the list above
3. Category names should follow Title Case (e.g., "Business Fundamentals", not "business fundamentals")
4. Group by PRIMARY CONCEPT - if a question touches multiple topics, assign to the MOST FUNDAMENTAL/CORE one
5. Think SEMANTICALLY, not by keywords - understand what the question is really testing
6. Create GENERAL categories that help teachers understand curriculum weightage
7. Return ONLY valid JSON - no explanations, no markdown, no additional text

Generate the categorization now following these steps exactly:`;
}
