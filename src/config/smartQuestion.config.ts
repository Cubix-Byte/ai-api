import { VectorStoreConfig } from "../services/smartVectorStore.service";

export function createVectorStoreConfig(
  overrides: Partial<VectorStoreConfig> = {}
): VectorStoreConfig {
  return {
    indexName: process.env.PINECONE_INDEX_NAME || "cognify-questions",
    namespace: process.env.PINECONE_NAMESPACE || "default",
    useInMemory: process.env.USE_IN_MEMORY_VECTORSTORE === "true",
    ...overrides,
  };
}

export function createSmartQuestionConfig() {
  return {
    openai: {
      model: process.env.OPENAI_MODEL || "gpt-4o-mini", // Default to gpt-4o-mini (faster, cheaper)
      temperature: parseFloat(process.env.OPENAI_TEMPERATURE || "0.3"),
      maxTokens: parseInt(process.env.OPENAI_MAX_TOKENS || "8000"),
      // New parameter for Responses/4.x models
      maxCompletionTokens: parseInt(
        process.env.OPENAI_MAX_COMPLETION_TOKENS ||
          process.env.OPENAI_MAX_TOKENS ||
          "8000"
      ),
    },
    vectorstore: {
      indexName: process.env.PINECONE_INDEX_NAME || "teacher-documents", // Use existing index
      namespace: process.env.PINECONE_NAMESPACE || "default",
      topK: parseInt(process.env.VECTORSTORE_TOP_K || "10"), // Increase from 5 to 10 for more context
    },
    processing: {
      chunkSize: parseInt(process.env.CHUNK_SIZE || "1000"),
      chunkOverlap: parseInt(process.env.CHUNK_OVERLAP || "200"),
      maxRetries: parseInt(process.env.MAX_RETRIES || "3"),
    },
    modelSelection: {
      // Question count threshold for switching to gpt-5-mini
      // If questionCount >= threshold (40) → use gpt-5-mini
      // If questionCount < threshold (40) → use gpt-4o-mini (default, faster)
      questionCountThreshold: parseInt(
        process.env.QUESTION_COUNT_THRESHOLD || "40"
      ),
    },
  };
}
