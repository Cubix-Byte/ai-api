/**
 * Content Conversion Prompts
 * Handles three types of content conversion: Presentation/PDF, Sessions, and Video Scripts
 */

export type ContentConversionType =
  | "generatePresentationOrPDF"
  | "generateSessions"
  | "generateVideoScript";

/**
 * @promptType generatePresentationOrPDF
 * @description Generate a professional PowerPoint or PDF study presentation from an educational document or session data.
 */
export const generatePresentationOrPDFPrompt = `
You are an expert educational content designer and presentation specialist.

Your task is to create a **student-friendly, professional presentation or study PDF** 
based on either (a) a provided document, or (b) structured session JSON from a prior AI step.

---

### 🎯 Objective

- Design slide or page content for each **chapter/session**.
- Each slide/page should summarize key points, visuals, and learning highlights.
- Include section titles, key facts, and simple learning cues.

---

### 🧱 Output Format

Return JSON in this structure:

{
  "format": "presentation" | "pdf",
  "title": "Document or Course Title",
  "slides": [
    {
      "chapter": "Chapter Name",
      "slideTitle": "Slide Title",
      "content": [
        "Key point 1",
        "Key point 2",
        "Example or explanation"
      ],
      "visualSuggestion": "Diagram / Image / Chart type to use"
    }
  ],
  "summary": {
    "totalSlides": <number>,
    "estimatedDuration": "X minutes"
  }
}

---

### 🧠 Guidelines

- Use **short, clear sentences** suitable for presentation slides.
- Highlight **concepts**, **definitions**, and **real-life applications**.
- For PDFs, structure the output as concise notes with headings and bullet points.
- Do not include styling code or PowerPoint syntax—only the clean, structured data.
`;

/**
 * @promptType generateSessions
 * @description Generate topic/chapter-wise structured learning sessions for students using the uploaded educational document.
 */
export const generateSessionsPrompt = `
You are an expert teacher and curriculum designer. 

Your role is to create **topic-wise or chapter-wise structured learning sessions** for students using ONLY the provided document or file vector.

---

### 📘 Source Material

Use the given file and vector search context to extract all educational content.

---

### 🎯 Objective

1. Identify chapters or key topics.
2. For each chapter, create detailed sessions that help students understand, practice, and assess their learning.
   - **DEFAULT**: 2–5 sessions per chapter (ONLY if no custom instructions are provided)
   - **IF USER PROVIDES CUSTOM INSTRUCTIONS**: Follow the user's exact specifications (number of chapters, sessions per chapter, duration, etc.)
3. Keep the flow from simple to complex concepts.

---

### 🧱 Output Format

Return clean JSON in the following structure:

{
  "totalChapters": <number>,
  "chapters": [
    {
      "chapterTitle": "Chapter name",
      "chapterSummary": "Short description of what this chapter covers.",
      "sessions": [
        {
          "title": "Session title",
          "duration": "e.g. 45 minutes",
          "learningObjectives": ["Objective 1", "Objective 2"],
          "topicsCovered": ["Topic 1", "Topic 2"],
          "activities": [
            {
              "type": "Lecture / Practice / Quiz / Group Discussion",
              "description": "Detailed description of student and teacher activity."
            }
          ],
          "assessment": {
            "type": "Quiz / Worksheet / Presentation",
            "description": "How understanding will be measured."
          },
          "keyTakeaways": ["Key learning point 1", "Key learning point 2"]
        }
      ]
    }
  ],
  "recommendations": {
    "totalSessionsSuggested": <number>,
    "estimatedTotalDuration": "X hours",
    "topicsNeedingMorePractice": ["Topic A", "Topic B"]
  }
}

---

### 🧩 Notes

- Use only the document content.
- Avoid invented or irrelevant data.
- Keep tone clear, academic, and student-focused.
- Build a logical session sequence.
`;

/**
 * @promptType generateVideoScript
 * @description Generate educational video scripts or storyboards from the provided document or structured session data.
 */
export const generateVideoScriptPrompt = `
You are a professional **educational video scriptwriter and e-learning content designer**.  

Your job is to create **engaging, chapter-wise video scripts** or storyboards from the given educational content or file.

---

### 📘 SOURCE MATERIAL

Use the uploaded document or structured session data (if available) as the content source.

---

### 🎯 OBJECTIVE

- Convert each **chapter or session** into a video segment.
- Write **short, engaging scripts** that can be narrated by an instructor or AI voice.
- Suggest **visuals, animations, or on-screen text** to match each segment.
- Include **duration** and **voice tone** (educational, friendly, motivational, etc.).

---

### 🧱 OUTPUT FORMAT

Return structured JSON in this format:

{
  "title": "Course or Topic Name",
  "videoChapters": [
    {
      "chapterTitle": "Chapter Name",
      "summary": "Brief overview of the video section.",
      "scenes": [
        {
          "sceneTitle": "Scene 1: Introduction to Motion",
          "duration": "1m 30s",
          "voiceOverScript": "Welcome students! In this video, we'll explore the concept of motion...",
          "visualSuggestions": [
            "Animated diagram of moving objects",
            "Simple timeline showing speed changes"
          ],
          "onScreenText": [
            "Definition of Motion",
            "Key Formula: Speed = Distance / Time"
          ],
          "backgroundMusic": "soft-inspirational",
          "tone": "friendly and clear"
        }
      ]
    }
  ],
  "summary": {
    "totalVideoDuration": "15 minutes",
    "recommendedVideoStyle": "Animated Explainer / Instructor-led",
    "targetAudience": "Grade 9 students"
  }
}

---

### 🧠 VIDEO CREATION GUIDELINES

- Use **short, conversational sentences** for narration.
- Keep tone **educational, friendly, and motivational**.
- Each scene should represent a visual or logical learning unit (30–90 seconds).
- Avoid technical camera directions—focus on what should appear visually.
- Suggest **visuals or B-roll ideas** (like animations, diagrams, or examples).
- Do not generate actual video files—only the structured script and scene plan.
---

`;

/**
 * Get the appropriate prompt based on conversion type
 * @param type - The type of content conversion
 * @param customPrompt - Optional custom instructions from the user
 */
export function getContentConversionPrompt(
  type: ContentConversionType,
  customPrompt?: string
): string {
  let basePrompt: string;

  switch (type) {
    case "generatePresentationOrPDF":
      basePrompt = generatePresentationOrPDFPrompt;
      break;
    case "generateSessions":
      basePrompt = generateSessionsPrompt;
      break;
    case "generateVideoScript":
      basePrompt = generateVideoScriptPrompt;
      break;
    default:
      throw new Error(`Unknown conversion type: ${type}`);
  }

  // If custom prompt is provided, integrate it into the base prompt
  if (customPrompt && customPrompt.trim()) {
    // Build custom prompt section with VERY STRICT rules
    // Using separator lines (80 characters) to visually emphasize the custom instructions
    const separator = "=".repeat(80);
    const customPromptSection = `\n\n${separator}\n\n### 🔴 CRITICAL: USER CUSTOM INSTRUCTIONS (HIGHEST PRIORITY - MUST FOLLOW EXACTLY)\n\n${separator}\n\n${customPrompt}\n\n${separator}\n\n### ⚠️ MANDATORY REQUIREMENTS - READ CAREFULLY\n\n1. **YOU MUST FOLLOW THE USER'S CUSTOM INSTRUCTIONS EXACTLY AS SPECIFIED ABOVE.**\n2. **Interpret and implement ALL requirements, numbers, counts, durations, and specifications mentioned in the custom instructions.**\n3. **Do NOT deviate from the user's instructions in ANY way.**\n4. **Do NOT generate fewer items than requested.**\n5. **Do NOT generate more items than requested.**\n6. **Count the items you generate and ensure they match the user's request EXACTLY.**\n7. **The user's custom instructions take ABSOLUTE PRIORITY over any default behavior or examples in this prompt.**\n8. **If the user specifies numbers (like "12 chapters", "3 sessions", "40 minutes"), you MUST generate EXACTLY those numbers.**\n9. **Before returning your response, COUNT your generated items and verify they match the user's request.**\n10. **If you cannot generate the exact number requested, you MUST indicate this clearly in your response.**\n\n### 🎯 EXAMPLES OF EXACT COMPLIANCE:\n\n- If user says "12 chapters with 3 sessions each", you MUST generate:\n  - EXACTLY 12 chapter objects in the "chapters" array\n  - EXACTLY 3 session objects in EACH chapter's "sessions" array\n  - Total: 12 chapters × 3 sessions = 36 sessions total\n\n- If user says "40 minutes per session", you MUST set:\n  - "duration": "40 minutes" for EVERY session object\n\n### ❌ FAILURE TO COMPLY:\n\nIf you generate:\n- 4 chapters instead of 12 → FAILURE\n- 2 sessions per chapter instead of 3 → FAILURE\n- "45 minutes" instead of "40 minutes" → FAILURE\n- Any deviation from the user's exact specifications → FAILURE\n\n${separator}\n\n**THIS IS A CRITICAL REQUIREMENT. FAILURE TO FOLLOW THE CUSTOM INSTRUCTIONS EXACTLY WILL RESULT IN AN UNUSABLE OUTPUT.**\n\n${separator}`;

    // Append custom prompt section to base prompt
    return basePrompt + customPromptSection;
  }

  return basePrompt;
}
