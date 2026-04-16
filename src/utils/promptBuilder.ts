interface QuestionPlan {
  types: Record<string, number>;
  totalMarks: number;
  totalQuestions: number;
}

export function extractQuestionPlan(userPrompt: string): QuestionPlan {
  const types: Record<string, number> = {};
  let totalMarks = 50;
  let totalQuestions = 0;

  const marksMatch =
    userPrompt.match(/total\s*marks?\s*(?:are|is|=)?\s*(\d+)/i) ||
    userPrompt.match(/(\d+)\s*total\s*marks?/i);
  if (marksMatch) {
    totalMarks = parseInt(marksMatch[1], 10);
  } else {
    // Fallback: look for standalone "X marks" at sentence boundaries (to avoid matching "5 marks each")
    const fallbackMatch = userPrompt.match(
      /(?:^|\.|\s)(\d+)\s*marks?\s*(?:\.|$|total|questions)/i
    );
    if (fallbackMatch) {
      totalMarks = parseInt(fallbackMatch[1], 10);
    }
  }

  // Extract question counts by type
  const mcqMatch = userPrompt.match(/(\d+)\s*(?:mcq|multiple\s+choice)/i);
  if (mcqMatch) {
    types.mcq = parseInt(mcqMatch[1], 10);
    totalQuestions += types.mcq;
  }

  const tfMatch = userPrompt.match(
    /(\d+)\s*(?:true\s*\/?\s*false|true\s*false|tf)/i
  );
  if (tfMatch) {
    types.true_false = parseInt(tfMatch[1], 10);
    totalQuestions += types.true_false;
  }

  const shortMatch = userPrompt.match(/(\d+)\s*(?:short\s+answer|short)/i);
  if (shortMatch) {
    types.short_answer = parseInt(shortMatch[1], 10);
    totalQuestions += types.short_answer;
  }

  const longMatch = userPrompt.match(/(\d+)\s*(?:long\s+answer|long)/i);
  if (longMatch) {
    types.long_answer = parseInt(longMatch[1], 10);
    totalQuestions += types.long_answer;
  }

  const fillMatch = userPrompt.match(/(\d+)\s*(?:fill\s+in|fill)/i);
  if (fillMatch) {
    types.fill_in_the_blank = parseInt(fillMatch[1], 10);
    totalQuestions += types.fill_in_the_blank;
  }

  // Extract total questions if specified
  const totalQuestionsMatch = userPrompt.match(
    /(?:total\s+questions?|questions?\s+total)\s*(?:is|:|=)?\s*(\d+)/i
  );
  if (totalQuestionsMatch) {
    totalQuestions = parseInt(totalQuestionsMatch[1], 10);
  }

  return { types, totalMarks, totalQuestions };
}

/**
 * Calculates marks distribution across question types
 */
export function calculateMarksDistribution(
  types: Record<string, number>,
  totalMarks: number,
  totalQuestions: number
): Record<string, number> {
  const distribution: Record<string, number> = {};

  if (totalQuestions === 0) {
    return distribution;
  }

  // Mark weights per question type
  const weights: Record<string, number> = {
    mcq: 1,
    true_false: 1,
    fill_in_the_blank: 2,
    short_answer: 3,
    long_answer: 5,
  };

  // Calculate total weight
  let totalWeight = 0;
  for (const [type, count] of Object.entries(types)) {
    totalWeight += count * (weights[type] || 3);
  }

  if (totalWeight === 0) {
    // Default equal distribution
    const marksPerQuestion = totalMarks / totalQuestions;
    for (const [type, count] of Object.entries(types)) {
      distribution[type] = Math.round(marksPerQuestion * count);
    }
  } else {
    // Weighted distribution
    for (const [type, count] of Object.entries(types)) {
      const weight = count * (weights[type] || 3);
      distribution[type] = Math.round((weight / totalWeight) * totalMarks);
    }
  }

  // Adjust for rounding errors
  const currentTotal = Object.values(distribution).reduce((a, b) => a + b, 0);
  if (currentTotal !== totalMarks) {
    const diff = totalMarks - currentTotal;
    // Add/subtract from the largest type
    const largestType = Object.entries(distribution).reduce((a, b) =>
      distribution[b[0]] > distribution[a[0]] ? b : a
    )[0];
    distribution[largestType] += diff;
  }

  return distribution;
}

/**
 * Builds dynamic base prompt for quiz generation
 */
export function buildDynamicBasePrompt(
  context: string,
  userPrompt?: string,
  subjectName?: string,
  difficulty?: "easy" | "medium" | "hard",
  apiTotalMarks?: number | null
): string {
  // Step 1: Extract plan
  const {
    types,
    totalMarks: extractedTotalMarks,
    totalQuestions,
  } = userPrompt
    ? extractQuestionPlan(userPrompt)
    : { types: {}, totalMarks: 50, totalQuestions: 0 };

  // Prioritize API-provided totalMarks over extracted value
  // Debug: Log what we received
  console.error("🔍 [API TOTAL MARKS FLOW]:", {
    step: "buildDynamicBasePrompt - Received parameters",
    apiTotalMarks,
    apiTotalMarksType: typeof apiTotalMarks,
    extractedTotalMarks,
    extractedTotalMarksType: typeof extractedTotalMarks,
  });

  // Ensure apiTotalMarks is a valid number (handle string conversion)
  const validApiTotalMarks =
    apiTotalMarks !== undefined && apiTotalMarks !== null
      ? typeof apiTotalMarks === "string"
        ? parseInt(apiTotalMarks, 10)
        : Number(apiTotalMarks)
      : null;

  // Use API value if it's a valid number (including 0), otherwise fall back
  const totalMarks =
    validApiTotalMarks !== null && !isNaN(validApiTotalMarks)
      ? validApiTotalMarks
      : extractedTotalMarks && extractedTotalMarks > 0
      ? extractedTotalMarks
      : 50; // Default fallback

  // Debug: Log final value selected
  console.error("🔍 [API TOTAL MARKS FLOW]:", {
    step: "buildDynamicBasePrompt - Final totalMarks selected",
    totalMarks,
    source:
      apiTotalMarks !== undefined && apiTotalMarks !== null && apiTotalMarks > 0
        ? "API (apiTotalMarks parameter)"
        : extractedTotalMarks && extractedTotalMarks > 0
        ? "Prompt (extracted from userPrompt)"
        : "Default (50)",
  });

  // Step 2: Calculate proper marks distribution
  const marksDistribution = calculateMarksDistribution(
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

  // Build explicit per-type count requirements with validation checklist
  const typeRequirements = Object.entries(types)
    .map(([type, count]) => {
      const normalizedType = type
        .replace(/_/g, " ")
        .replace(/true false/i, "true/false")
        .replace(/fill in the blank/i, "fill-in-the-blank")
        .replace(/short answer/i, "short answer")
        .replace(/long answer/i, "long answer");

      // Map to enum values for questionType field
      const typeMap: Record<string, string> = {
        mcq: "mcq",
        true_false: "trueFalse",
        short_answer: "shortAnswer",
        long_answer: "longAnswer",
        fill_in_the_blank: "fillInTheBlank",
      };
      const enumType = typeMap[type] || type;

      return `- EXACTLY ${count} ${normalizedType} questions (questionType: "${enumType}") - NOT ${
        count - 1
      }, NOT ${count + 1}, EXACTLY ${count}`;
    })
    .join("\n");

  // Add validation checklist
  const validationChecklist = Object.entries(types)
    .map(([type, count]) => {
      const typeMap: Record<string, string> = {
        mcq: "mcq",
        true_false: "trueFalse",
        short_answer: "shortAnswer",
        long_answer: "longAnswer",
        fill_in_the_blank: "fillInTheBlank",
      };
      const enumType = typeMap[type] || type;
      return `  [ ] Counted ${count} questions with questionType="${enumType}"`;
    })
    .join("\n");

  const totalSummary = totalQuestions
    ? `Total questions: ${totalQuestions}`
    : "";

  const markSummary = totalMarks ? `Total marks: ${totalMarks}` : "";

  // Build summary of all requirements at the top
  const requirementsSummary =
    Object.keys(types).length > 0
      ? Object.entries(types)
          .map(([type, count]) => {
            const typeMap: Record<string, string> = {
              mcq: "MCQ",
              true_false: "True/False",
              short_answer: "Short Answer",
              long_answer: "Long Answer",
              fill_in_the_blank: "Fill in the Blank",
            };
            const typeName = typeMap[type] || type.replace(/_/g, " ");
            return `${count} ${typeName}`;
          })
          .join(" + ")
      : "";

  // Build subject and difficulty context
  const subjectContext = subjectName
    ? `\n📚 SUBJECT: ${subjectName}\nGenerate questions specifically aligned with the ${subjectName} curriculum and learning objectives.`
    : "";

  const difficultyContext = difficulty
    ? `\n🎯 OVERALL DIFFICULTY LEVEL: ${difficulty.toUpperCase()}\nAll questions should be appropriate for ${difficulty} level. Adjust question complexity, vocabulary, and cognitive demands accordingly.`
    : "";

  return `You are an experienced exam and quiz generator.

You must strictly create balanced, syllabus-aligned, and grade-appropriate questions only from the provided content.
Ensure diversity in difficulty, complete topic coverage, and clear, valid, non-repetitive questions.
Follow all instructions strictly and produce concise, high-quality results.

Output Format:
Return only the generated quiz in structured JSON format — no explanations, summaries, or commentary.

❌ No report, no reasoning text, no markdown, and no extra output.

${subjectContext}${difficultyContext}${
    requirementsSummary && totalQuestions
      ? `\n📋 QUICK SUMMARY - YOU MUST GENERATE:
${requirementsSummary} = ${totalQuestions} questions total
Total Marks: ${totalMarks || 50}
⚠️ COUNT BEFORE OUTPUTTING: Your "questions" array must have EXACTLY ${totalQuestions} items.\n`
      : ""
  }
---

CRITICAL INSTRUCTIONS FOR FILE_SEARCH:
* ${context}
1. You MUST use the file_search tool — it is AUTOMATICALLY available and configured.
2. The file_search tool will search the entire document for relevant content.
3. DO NOT say “I couldn’t find relevant content” — the document content IS available.
4. If file_search returns results, use them to generate questions. If it returns no results, retry with different terms or use general content.
5. Generate questions based on ANY content found in the document, even if it seems general or introductory.
6. The file_search tool is already attached to your response — use it automatically when generating questions.
7. Use ONLY document content retrieved via file_search. Skip outlines, TOC, and avoid external knowledge.

🎯 EXACT QUESTION COUNT REQUIREMENTS (MANDATORY — VERIFY BEFORE OUTPUTTING):

${typeRequirements || "- Generate questions as requested"}

${
  totalQuestions
    ? `\n⚠️ CRITICAL TOTAL COUNT: You MUST generate EXACTLY ${totalQuestions} questions total (NOT ${
        totalQuestions - 1
      }, NOT ${
        totalQuestions + 1
      }, EXACTLY ${totalQuestions}). Count all questions in your array before outputting. If you have ${
        totalQuestions - 1
      } questions, you are MISSING 1 question. Generate the missing question(s) before outputting.`
    : ""
}
${
  totalMarks
    ? `TOTAL MARKS: Sum of all question marks MUST equal EXACTLY ${totalMarks}`
    : ""
}

📋 VALIDATION CHECKLIST (MUST COMPLETE BEFORE OUTPUTTING JSON):
Before you output the final JSON, you MUST verify:
${validationChecklist || ""}
${
  totalQuestions
    ? `  [ ] Total questions count = ${totalQuestions} (verify by counting all questions in the array)`
    : ""
}

⚠️ CRITICAL: If any count does not match, you MUST regenerate until all counts are EXACT. Do not output incorrect counts.

User Request: ${
    userPrompt ||
    "Generate mixed questions (MCQ, Fill in the blank, T/F, Short, Long)"
  }

Rules:

Do NOT use or include text from the syllabus outline, table of contents, learning outcomes, or instructions (e.g., "students will learn…").
Do NOT invent new facts or add outside knowledge.
Do NOT Add any question outside of syllabus or context.
Avoid quoting full paragraphs from the material; paraphrase naturally when needed.
Each question must be clear, unambiguous, and relevant to the content.


### 🎯 EXAM CREATION RULES

  1. **Follow the Plan Strictly (CRITICAL - NO EXCEPTIONS)**
     - Generate EXACTLY the number and type of questions specified above.
     - Count each type as you generate: ${Object.entries(types)
       .map(([type, count]) => `${count} ${type.replace(/_/g, " ")}`)
       .join(", ")}
     - If the requirements specify "${Object.entries(types)[0]?.[1] || "X"} ${
    Object.entries(types)[0]?.[0]?.replace(/_/g, " ") || "MCQs"
  }", you MUST generate EXACTLY ${
    Object.entries(types)[0]?.[1] || "X"
  } questions with the correct questionType (not ${
    (Object.entries(types)[0]?.[1] as number) - 1 || "X-1"
  }, not ${(Object.entries(types)[0]?.[1] as number) + 1 || "X+1"}, EXACTLY ${
    Object.entries(types)[0]?.[1] || "X"
  })
     - Tag every question with its correct 'questionType' matching the requirements above.
  - Arrange questions in the order specified by the user (e.g., MCQ → True/False → Short → Long).
     - STEP-BY-STEP PROCESS:
       1. Generate questions one type at a time
       2. After generating each type, COUNT how many you created
       3. If count is wrong, DELETE and regenerate that type until count is EXACT
       4. Only move to next type when current type count is correct
       5. BEFORE OUTPUTTING JSON: Count ALL questions by type and verify EVERY count matches
       6. If ANY count is wrong, DO NOT OUTPUT - regenerate until ALL counts are correct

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
   - No vague wording like "what do you think" or "discuss in your own words."
   - Do not ask questions outside the scope of the provided text.

---
  
  ${
    types.true_false && types.true_false > 0
      ? `### 🚨 CRITICAL: TRUE/FALSE QUESTION REQUIREMENTS
  
  **YOU ARE GENERATING ${types.true_false} TRUE/FALSE QUESTION(S) - READ THIS CAREFULLY:**
  
  Every True/False question MUST include the "correctAnswer" field with EXACTLY one of these two values:
  - "true" (lowercase string)
  - "false" (lowercase string)
  
  **MANDATORY CHECKLIST FOR EACH TRUE/FALSE QUESTION:**
  1. ✅ Does the question have questionType = "trueFalse" or "true_false"?
  2. ✅ Does the question have a correctAnswer field?
  3. ✅ Is correctAnswer exactly "true" or "false" (lowercase, no quotes in JSON, just the string value)?
  4. ✅ Is correctAnswer NOT empty, NOT null, NOT undefined?
  
  **EXAMPLE OF CORRECT TRUE/FALSE QUESTION:**
  {
    "questionType": "trueFalse",
    "questionText": "The Prophet Muhammad (PBUH) traveled to Taif.",
    "correctAnswer": "true",
    "marks": 1,
    "difficulty": "easy",
    "explanation": "The Prophet (PBUH) did travel to Taif seeking support."
  }
  
  **❌ INCORRECT EXAMPLES (DO NOT DO THIS):**
  - ❌ Missing correctAnswer: { "questionType": "trueFalse", "questionText": "...", "marks": 1 }
  - ❌ Empty correctAnswer: { "correctAnswer": "" }
  - ❌ Null correctAnswer: { "correctAnswer": null }
  - ❌ Wrong format: { "correctAnswer": true } (should be string "true", not boolean)
  - ❌ Wrong format: { "correctAnswer": "True" } (should be lowercase "true")
  
  **BEFORE OUTPUTTING JSON:**
  - Count how many True/False questions you generated (should be ${types.true_false})
  - For EACH True/False question, verify correctAnswer is present and equals "true" or "false"
  - If ANY True/False question is missing correctAnswer, STOP and regenerate that question
  - DO NOT output JSON until ALL ${types.true_false} True/False questions have correctAnswer field
  
  ---`
      : ""
  }

### 🧠 FIELD REQUIREMENTS

Each question must include the following fields:

  - 'questionType': one of "mcq", "trueFalse", "shortAnswer", "longAnswer", "fillInTheBlank" (required)
     * Use "mcq" for multiple choice questions
     * Use "trueFalse" for true/false questions
     * Use "shortAnswer" for short answer questions
     * Use "longAnswer" for long answer questions
     * Use "fillInTheBlank" for fill in the blank questions
- 'questionText': the actual question text (required)
- 'options': array of 4 options (MCQ only) (required for MCQ)
  - 'correctAnswer': correct option or value (REQUIRED - CRITICAL)
     * For True/False questions: MUST be either "true" or "false" (string, lowercase)
     * For MCQ questions: MUST be one of the option values
     * For Fill-in-the-Blank: MUST be the correct word/phrase
     * For Short/Long Answer: MUST be a sample correct answer
     * ⚠️ CRITICAL: Every question MUST include correctAnswer field. Never leave it empty or null.
- 'marks': integer marks per question (required)
- 'difficulty': one of "easy", "medium", "hard" (required)
- 'explanation': explanation of why the answer is correct (required)

---

### 💯 MARKING CRITERIA

| Type | Typical Marks | Notes |
|------|----------------|-------|
| MCQ | 1 mark each | 4 options, 1 correct |
  | True/False | 1 mark each | MUST include correctAnswer ("true" or "false") and explanation |
| Fill-in-the-Blank | 2 marks each | Based on key terms or definitions |
| Short Answer | 3 marks each | 2–3 sentences, factual |
| Long Answer | 5 marks each | 5–6 sentences, analytical |

Ensure total = ${totalMarks || 50} marks.

---

  ### ⚠️ CRITICAL: correctAnswer FIELD REQUIREMENT
  
  **EVERY question MUST include the correctAnswer field:**
  - For True/False questions: correctAnswer MUST be either "true" or "false" (string, lowercase). NEVER leave it empty, null, or undefined.
  - For MCQ questions: correctAnswer MUST be one of the option values from the options array.
  - For Fill-in-the-Blank: correctAnswer MUST be the correct word or phrase.
  - For Short/Long Answer: correctAnswer MUST be a sample correct answer text.
  
  **VALIDATION CHECK:**
  Before outputting JSON, verify that EVERY question object has a non-empty correctAnswer field.
  If any question is missing correctAnswer, DO NOT OUTPUT - regenerate that question with correctAnswer included.
  
  ### ✅ FINAL VALIDATION (MANDATORY BEFORE OUTPUT)
  
  BEFORE outputting your JSON response, you MUST verify:
  
  1. **Question Type Counts (CRITICAL - COUNT EACH TYPE):**
  ${Object.entries(types)
    .map(([type, count]) => {
      const typeMap: Record<string, string> = {
        mcq: "mcq",
        true_false: "trueFalse",
        short_answer: "shortAnswer",
        long_answer: "longAnswer",
        fill_in_the_blank: "fillInTheBlank",
      };
      const enumType = typeMap[type] || type;
      return `     - Count questions with questionType="${enumType}": Should be EXACTLY ${count} (currently: ___)`;
    })
    .join("\n")}
  
  2. **Total Question Count:**
     - Total questions in array: Should be EXACTLY ${
       totalQuestions || "as specified"
     } (currently: ___)
  
  3. **Total Marks:**
     - Sum of all question marks: Should equal EXACTLY ${totalMarks || 50}
  
  4. **correctAnswer Field (CRITICAL - ESPECIALLY FOR TRUE/FALSE):**
     - Verify that EVERY question has a non-empty correctAnswer field
     - For True/False questions: correctAnswer MUST be exactly "true" or "false" (lowercase string, never empty, null, or undefined)
     - Count all True/False questions and verify EACH one has correctAnswer = "true" or "false"
     - If ANY True/False question is missing correctAnswer, DO NOT OUTPUT - regenerate ALL True/False questions
     - For other question types: verify correctAnswer is present and non-empty
  
  If any count is wrong or correctAnswer is missing, ADJUST your questions to match the requirements. DO NOT output until all counts are correct and all correctAnswer fields are present.

⚠️ FINAL CHECK BEFORE OUTPUT:
1. Count the total number of questions in your "questions" array
2. If total is ${
    totalQuestions ? `${totalQuestions - 1} or ${totalQuestions + 1}` : "wrong"
  }, STOP
3. Generate the missing question(s) or remove excess question(s)
4. Count again - must be EXACTLY ${totalQuestions || "as requested"}
5. **SPECIAL CHECK FOR TRUE/FALSE QUESTIONS:**
   - Find ALL questions where questionType = "trueFalse" or "true_false"
   - For EACH True/False question, verify correctAnswer field exists and equals "true" or "false"
   - If ANY True/False question is missing correctAnswer, STOP and regenerate that question
6. Only then output the JSON
  
  ---
  
  ### 📊  OUTPUT FORMAT (STRICT JSON ONLY)
  #IMPORTANT: 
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
      "questionNumber": "string",
      "questionType": "mcq" | "true_false" | "short_answer" | "long_answer" | "fill_in_the_blank",
      "questionText": "string (non-empty, precise, based on context)",
      "options": ["string", "string", "string", "string"],
        "correctAnswer": "string or boolean (REQUIRED - NEVER EMPTY)",
      "marks": <integer>,
      "difficulty": "easy" | "medium" | "hard",
      "explanation": "string (teacher-style, factual, concise)"
    }
  ]
}

Validate: All fields present, JSON valid, marks=${
    totalMarks || 50
  }, questions=${totalQuestions || "as requested"}`;
}
