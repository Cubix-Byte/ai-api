// Debug script to test OpenAI question generation
const OpenAI = require("openai");

const openai = new OpenAI({
  apiKey: process.env.OPENAI_API_KEY,
});

async function testQuestionGeneration() {
  try {
    console.log("🔧 Testing OpenAI question generation...");

    const prompt = `
Context from document:
Machine learning is a subset of artificial intelligence that enables computers to learn and improve from experience without being explicitly programmed. It involves algorithms that can identify patterns in data and make predictions or decisions based on that data.

Task: Generate EXACTLY 5 mcq questions based on the above context.

Requirements:
- Generate EXACTLY 5 questions (not more, not less)
- Difficulty level: medium
- Question type: mcq
- Include explanations: true

Please generate questions that test understanding of the key concepts in the context.
Return the response in JSON format with the following structure:
{
  "questions": [
    {
      "question": "string",
      "options": ["string"],
      "answer": "string",
      "explanation": "string",
      "difficulty": "easy|medium|hard"
    }
  ]
}

IMPORTANT: Make sure to include exactly 5 questions in the questions array.
`;

    const response = await openai.chat.completions.create({
      model: "gpt-4o-mini", // Use a model that supports JSON mode
      messages: [
        {
          role: "system",
          content:
            "You are an expert question generator. Generate high-quality educational questions based on the provided context. Always respond with valid JSON.",
        },
        {
          role: "user",
          content: prompt,
        },
      ],
      temperature: 0.7,
      max_tokens: 2000,
      response_format: { type: "json_object" },
    });

    const content = response.choices[0]?.message?.content;
    console.log("📋 OpenAI Response:");
    console.log(content);

    const parsed = JSON.parse(content);
    console.log("📋 Parsed Response:");
    console.log(JSON.stringify(parsed, null, 2));

    console.log("📋 Number of questions:", parsed.questions?.length || 0);
  } catch (error) {
    console.error("❌ Error:", error.message);
  }
}

testQuestionGeneration();
