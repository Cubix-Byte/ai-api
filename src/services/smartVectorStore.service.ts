import { OpenAIEmbeddings } from "@langchain/openai";
import { Pinecone } from "@pinecone-database/pinecone";
import { createVectorStoreConfig } from "../config/smartQuestion.config";
import {
  VectorStoreDocument,
  VectorSearchResult,
  DocumentChunk,
} from "../types/smartQuestion.types";

// Simple Document interface for compatibility
interface Document {
  pageContent: string;
  metadata: Record<string, any>;
}

export interface VectorStoreConfig {
  indexName: string;
  namespace?: string;
  useInMemory?: boolean; // Fallback option
}

export class SmartVectorStore {
  private client: Pinecone | null = null;
  private index: any = null;
  private embeddings: OpenAIEmbeddings;
  private config: VectorStoreConfig;
  // Fallback in-memory storage
  private inMemoryDocuments: VectorStoreDocument[] = [];
  private useInMemoryFallback: boolean = false;
  private isInitialized: boolean = false;
  private initializationPromise: Promise<void> | null = null;

  constructor(config: Partial<VectorStoreConfig> = {}) {
    this.config = createVectorStoreConfig(config);
    this.useInMemoryFallback = this.config.useInMemory || false;
    this.embeddings = new OpenAIEmbeddings({
      model: "text-embedding-3-large", // 3072 dimensions - now supported by Pinecone index
    });
  }

  async initialize(): Promise<void> {
    // Return immediately if already initialized
    if (this.isInitialized) {
      return;
    }

    // If initialization is in progress, wait for it to complete
    if (this.initializationPromise) {
      return this.initializationPromise;
    }

    // Start initialization
    this.initializationPromise = this._doInitialize();
    return this.initializationPromise;
  }

  private async _doInitialize(): Promise<void> {
    if (this.useInMemoryFallback) {
      console.log("Using in-memory vector storage as fallback");
      this.isInitialized = true;
      return; // In-memory mode doesn't need initialization
    }

    try {
      if (!process.env.PINECONE_API_KEY) {
        throw new Error("PINECONE_API_KEY is required");
      }

      this.client = new Pinecone({
        apiKey: process.env.PINECONE_API_KEY,
      });

      // Check if index exists, create if it doesn't
      try {
        const indexList = await this.client.listIndexes();
        const indexExists = indexList.indexes?.some(
          (idx) => idx.name === this.config.indexName
        );

        if (!indexExists) {
          console.log(`Creating Pinecone index: ${this.config.indexName}`);
          await this.client.createIndex({
            name: this.config.indexName,
            dimension: 3072, // text-embedding-3-large dimension
            metric: "cosine",
            spec: {
              serverless: {
                cloud: "aws",
                region: "us-east-1",
              },
            },
          });

          // Wait a bit for index to be ready
          await new Promise((resolve) => setTimeout(resolve, 5000));
        }
      } catch (createError) {
        console.log(
          `Index creation failed, attempting to use existing index: ${createError}`
        );
      }

      // Get index
      this.index = this.client.index(this.config.indexName);

      console.log(
        `Vector store initialized with index: ${this.config.indexName}`
      );
      this.isInitialized = true;
    } catch (error) {
      console.error("Failed to initialize Pinecone:", error);
      console.log("Falling back to in-memory storage");
      this.useInMemoryFallback = true;
      this.isInitialized = true;
    }
  }

  /**
   * Store embeddings for file chunks
   */
  async storeEmbeddings(
    fileId: string,
    chunks: DocumentChunk[]
  ): Promise<void> {
    await this.initialize();

    try {
      // Generate embeddings for all chunks
      const texts = chunks.map((chunk) => chunk.content);
      const embeddings = await this.embeddings.embedDocuments(texts);

      const documents: VectorStoreDocument[] = chunks.map((chunk, index) => ({
        id: `${fileId}_${chunk.id}`,
        content: chunk.content,
        metadata: {
          fileId,
          chunkId: chunk.id,
          page: chunk.metadata.page,
          section: chunk.metadata.section,
          timestamp: new Date().toISOString(),
        },
        embedding: embeddings[index],
      }));

      if (this.useInMemoryFallback) {
        // Store in memory
        this.inMemoryDocuments.push(...documents);
        console.log(
          `Stored ${documents.length} chunks in memory for file ${fileId}`
        );
      } else {
        // Store in Pinecone
        const vectors = documents.map((doc) => ({
          id: doc.id,
          values: doc.embedding,
          metadata: {
            content: doc.content,
            fileId: doc.metadata.fileId,
            chunkId: doc.metadata.chunkId,
            page: doc.metadata.page,
            section: doc.metadata.section,
            timestamp: doc.metadata.timestamp,
          },
        }));

        await this.index.upsert(vectors);
        console.log(
          `Stored ${vectors.length} chunks in Pinecone for file ${fileId}`
        );
      }
    } catch (error) {
      console.error("Error storing embeddings:", error);
      throw new Error(`Failed to store embeddings: ${error}`);
    }
  }

  /**
   * Query similar chunks based on prompt
   */
  async querySimilarChunks(
    prompt: string,
    fileId?: string,
    topK: number = 5
  ): Promise<VectorSearchResult[]> {
    await this.initialize();

    try {
      // Generate embedding for the prompt
      const queryEmbedding = await this.embeddings.embedQuery(prompt);

      if (this.useInMemoryFallback) {
        // Search in memory
        const results = this.searchInMemory(queryEmbedding, fileId, topK);
        return results;
      } else {
        // Search in Pinecone
        const searchOptions: any = {
          vector: queryEmbedding,
          topK,
          includeMetadata: true,
        };

        if (fileId) {
          searchOptions.filter = { fileId };
        }

        const response = await this.index.query(searchOptions);

        return response.matches.map((match: any) => ({
          id: match.id,
          score: match.score,
          content: match.metadata.content,
          metadata: match.metadata,
        }));
      }
    } catch (error) {
      console.error("Error querying similar chunks:", error);
      throw new Error(`Failed to query similar chunks: ${error}`);
    }
  }

  /**
   * Search in memory storage (fallback)
   */
  private searchInMemory(
    queryEmbedding: number[],
    fileId?: string,
    topK: number = 5
  ): VectorSearchResult[] {
    let documents = this.inMemoryDocuments;

    if (fileId) {
      documents = documents.filter((doc) => doc.metadata.fileId === fileId);
    }

    // Calculate cosine similarity
    const results = documents.map((doc) => {
      const similarity = this.cosineSimilarity(queryEmbedding, doc.embedding);
      return {
        id: doc.id,
        score: similarity,
        content: doc.content,
        metadata: doc.metadata,
      };
    });

    // Sort by similarity and return top K
    return results.sort((a, b) => b.score - a.score).slice(0, topK);
  }

  /**
   * Calculate cosine similarity between two vectors
   */
  private cosineSimilarity(a: number[], b: number[]): number {
    if (a.length !== b.length) {
      throw new Error("Vectors must have the same length");
    }

    let dotProduct = 0;
    let normA = 0;
    let normB = 0;

    for (let i = 0; i < a.length; i++) {
      dotProduct += a[i] * b[i];
      normA += a[i] * a[i];
      normB += b[i] * b[i];
    }

    return dotProduct / (Math.sqrt(normA) * Math.sqrt(normB));
  }

  /**
   * Delete embeddings for a specific file
   */
  async deleteFileEmbeddings(fileId: string): Promise<void> {
    await this.initialize();

    try {
      if (this.useInMemoryFallback) {
        // Remove from memory
        this.inMemoryDocuments = this.inMemoryDocuments.filter(
          (doc) => doc.metadata.fileId !== fileId
        );
        console.log(`Deleted embeddings for file ${fileId} from memory`);
      } else {
        // Delete from Pinecone
        const filter = { fileId };
        await this.index.deleteMany(filter);
        console.log(`Deleted embeddings for file ${fileId} from Pinecone`);
      }
    } catch (error) {
      console.error("Error deleting file embeddings:", error);
      throw new Error(`Failed to delete file embeddings: ${error}`);
    }
  }

  /**
   * Get statistics about stored embeddings
   */
  async getStats(): Promise<{
    totalDocuments: number;
    totalFiles: number;
    indexName: string;
    isInMemory: boolean;
  }> {
    await this.initialize();

    if (this.useInMemoryFallback) {
      const uniqueFiles = new Set(
        this.inMemoryDocuments.map((doc) => doc.metadata.fileId)
      );
      return {
        totalDocuments: this.inMemoryDocuments.length,
        totalFiles: uniqueFiles.size,
        indexName: "in-memory",
        isInMemory: true,
      };
    } else {
      try {
        const stats = await this.index.describeIndexStats();
        return {
          totalDocuments: stats.totalVectorCount || 0,
          totalFiles: stats.namespaces
            ? Object.keys(stats.namespaces).length
            : 0,
          indexName: this.config.indexName,
          isInMemory: false,
        };
      } catch (error) {
        console.error("Error getting stats:", error);
        return {
          totalDocuments: 0,
          totalFiles: 0,
          indexName: this.config.indexName,
          isInMemory: false,
        };
      }
    }
  }

  /**
   * Convert LangChain Document to our format
   */
  static fromLangChainDocument(doc: Document): VectorStoreDocument {
    return {
      id: doc.metadata.id || `doc_${Date.now()}`,
      content: doc.pageContent,
      metadata: {
        fileId: doc.metadata.fileId || "unknown",
        chunkId: doc.metadata.chunkId || "unknown",
        page: doc.metadata.page,
        section: doc.metadata.section,
        timestamp: new Date().toISOString(),
      },
      embedding: [], // Will be filled when stored
    };
  }
}

// Export singleton instance
export const smartVectorStore = new SmartVectorStore();
