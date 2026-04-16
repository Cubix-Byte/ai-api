import mongoose, { Schema, Document as MongooseDocument } from "mongoose";

export interface ConversationMessage {
  role: "user" | "assistant";
  content: string;
  timestamp: number;
}

export interface IAIQuestionRun extends MongooseDocument {
  storageFileId: string; // ID from storage API
  examId?: string; // External exam identifier
  vectorProvider: "pinecone" | "openai" | "gemini" | "claude";
  vectorStoreId?: string; // when using OpenAI vector store
  vectorReady: boolean;
  openaiFileIds?: string[];
  previousResponseId?: string;
  instructions?: string;
  conversationHistory?: ConversationMessage[]; // Store conversation history for reference
  lastGeneratedQuestions?: any[]; // Store last generated questions for "add" requests
  fileMeta?: {
    fileName?: string;
    mimeType?: string;
    size?: number;
  };
  // Gemini-specific fields
  geminiFileUri?: string; // URI of file uploaded to Gemini
  geminiFileName?: string; // Name of file in Gemini
  // Claude-specific fields
  claudeFileId?: string; // File ID from Claude Files API
  claudeDocumentContent?: string; // Legacy: full document content (deprecated, use claudeFileId)
  claudeDocumentMimeType?: string; // MIME type of the document
  createdAt: Date;
  updatedAt: Date;
}

const AIQuestionRunSchema = new Schema<IAIQuestionRun>(
  {
    // Allow multiple runs for the same file (e.g., per examId)
    storageFileId: { type: String, required: true, index: true },
    // Unique per exam; sparse so documents without examId are allowed
    examId: { type: String, index: true, unique: true, sparse: true },
    vectorProvider: {
      type: String,
      enum: ["pinecone", "openai", "gemini", "claude"],
      default: "pinecone",
    },
    vectorStoreId: { type: String },
    vectorReady: { type: Boolean, default: false },
    openaiFileIds: [{ type: String }],
    previousResponseId: { type: String },
    instructions: { type: String },
    conversationHistory: [
      {
        role: { type: String, enum: ["user", "assistant"] },
        content: String,
        timestamp: Number,
      },
    ],
    lastGeneratedQuestions: [{ type: Schema.Types.Mixed }],
    fileMeta: {
      fileName: String,
      mimeType: String,
      size: Number,
    },
    // Gemini-specific fields
    geminiFileUri: { type: String },
    geminiFileName: { type: String },
    // Claude-specific fields
    claudeFileId: { type: String },
    claudeDocumentContent: { type: String },
    claudeDocumentMimeType: { type: String },
  },
  { timestamps: true }
);

export const AIQuestionRunModel = mongoose.model<IAIQuestionRun>(
  "AIQuestionRun",
  AIQuestionRunSchema
);
