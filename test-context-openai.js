// Test script to simulate the exact context retrieval process
const { Pinecone } = require("@pinecone-database/pinecone");
const OpenAI = require("openai");

async function testContextToOpenAI() {
  try {
    console.log("🔧 Testing context retrieval and OpenAI generation...");

    const pc = new Pinecone({ apiKey: process.env.PINECONE_API_KEY });
    const index = pc.index("teacher-documents");
    const openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });

    // Simulate the exact process from smartQuestion.service.ts
    const fileId = "68fac05a7bfd520e7ecdf845";
    const prompt =
      "Generate questions about software engineering, programming languages, and technical skills";

    console.log(`📋 FileId: ${fileId}`);
    console.log(`📋 Prompt: ${prompt}`);

    // Step 1: Get relevant context (simulate vector store query)
    const results = await index.query({
      vector: new Array(3072).fill(0.1), // Dummy vector for testing
      topK: 10,
      includeMetadata: true,
      includeValues: false,
      filter: {
        fileId: { $eq: fileId },
      },
    });

    console.log(
      `📊 Found ${results.matches?.length || 0} chunks from vector store`
    );

    let context = "";
    if (results.matches && results.matches.length > 0) {
      context = results.matches
        .map((result) => result.metadata?.content || "")
        .join("\n\n");
      console.log(`📋 Context length: ${context.length} characters`);
      console.log(`📋 Context preview: ${context.substring(0, 300)}...`);
    }

    // Step 2: Build the prompt (simulate buildQuestionPrompt)
    const maxQuestions = 5;
    const questionType = "mcq";
    const difficulty = "medium";
    const includeExplanations = true;

    const fullPrompt = `
Context from document:
${context}

Task: Generate EXACTLY ${maxQuestions} ${questionType} questions based on the above context.

Requirements:
- Generate EXACTLY ${maxQuestions} questions (not more, not less)
- Difficulty level: ${difficulty}
- Question type: ${questionType}
- Include explanations: ${includeExplanations}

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

IMPORTANT: Make sure to include exactly ${maxQuestions} questions in the questions array.
`;

    console.log(`📋 Full prompt length: ${fullPrompt.length} characters`);

    // Step 3: Call OpenAI
    const response = await openai.chat.completions.create({
      model: "gpt-4o-mini",
      messages: [
        {
          role: "system",
          content:
            "You are an expert question generator. Generate high-quality educational questions based on the provided context. Always respond with valid JSON.",
        },
        {
          role: "user",
          content: fullPrompt,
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
    console.log(
      `📋 Number of questions generated: ${parsed.questions?.length || 0}`
    );
  } catch (error) {
    console.error("❌ Error:", error.message);
  }
}

testContextToOpenAI();
