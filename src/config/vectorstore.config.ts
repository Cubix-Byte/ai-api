import { VectorStoreConfig } from "../services/smartVectorStore.service";

export interface VectorStoreConfigs {
  forDevelopment: (namespace: string) => VectorStoreConfig;
  forProduction: (namespace: string) => VectorStoreConfig;
}

export const VectorStoreConfigs: VectorStoreConfigs = {
  forDevelopment: (namespace: string): VectorStoreConfig => ({
    indexName: process.env.PINECONE_INDEX_NAME || "cognify-questions-dev",
    namespace: namespace,
    useInMemory: process.env.USE_IN_MEMORY_VECTORSTORE === "true" || true, // Default to in-memory for dev
  }),

  forProduction: (namespace: string): VectorStoreConfig => ({
    indexName: process.env.PINECONE_INDEX_NAME || "cognify-questions",
    namespace: namespace,
    useInMemory: process.env.USE_IN_MEMORY_VECTORSTORE === "true" || false, // Default to Pinecone for prod
  }),
};
