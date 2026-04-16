import { QuestionType } from "./question.types";

// Smart Question Generation Types
export interface SmartQuestionRequest {
  fileId: string;
  customPrompt?: string;
  questionType?: QuestionType[];
  options?: SmartQuestionOptions;
  // Optional external identifier to key runs (acts as primary key)
  examId?: string;
  // Optional incoming chat history from client
  chatHistory?: Array<{
    role: "user" | "assistant";
    content: string;
    timestamp?: number;
  }>;
  // Analysis mode support (optional)
  type?: "generate" | "analysis";
  existingQuestions?: GeneratedQuestion[];
  applyRecommendations?: boolean;
  // Total marks for the exam (if provided, will override prompt-extracted marks)
  totalMarks?: number | null;
  // Subject name for the exam
  subjectName?: string;
  // Overall difficulty level for the exam
  difficulty?: "easy" | "medium" | "hard";
}

export interface SmartQuestionOptions {
  difficulty?: "easy" | "medium" | "hard";
  maxQuestions?: number;
  includeExplanations?: boolean;
  language?: string;
  contextLength?: number;
  // These can also be passed in options
  totalMarks?: number | null;
  subjectName?: string;
  examDuration?: number; // Exam duration in minutes
}

export interface SmartQuestionResponse {
  success: boolean;
  message: string;
  data?: {
    sessionId: string;
    fileId: string;
    questions: GeneratedQuestion[];
    metadata: QuestionMetadata;
  };
  error?: string;
}

export interface GeneratedQuestion {
  id: string;
  type: QuestionType;
  question: string;
  options?: string[];
  answer?: string;
  marks?: number;
  explanation?: string;
  difficulty: "easy" | "medium" | "hard";
  context?: string;
  imageUrl?: string;
  videoUrl?: string;
  metadata?: {
    chunkId?: string;
    confidence?: number;
    source?: string;
  };
}

export interface QuestionMetadata {
  totalQuestions: number;
  questionTypes: {
    [key in QuestionType]: number;
  };
  difficulty: {
    easy: number;
    medium: number;
    hard: number;
  };
  processingTime: number;
  fileInfo: {
    fileName: string;
    fileSize: number;
    mimeType: string;
  };
  action?: "generated" | "added" | "modified"; // Indicates the action type for UI message
  questionsAdded?: number; // Number of questions added (for "add" requests)
  previousTotal?: number; // Previous total before adding (for "add" requests)
}

// Streaming Response Types
export interface StreamingQuestionChunk {
  type: "question" | "metadata" | "error" | "complete" | "analysis";
  data: GeneratedQuestion | QuestionMetadata | string | ExamAnalysisReport;
  sessionId: string;
  timestamp: string;
}

// Analysis Types (match service usage)
export interface AnalysisRecommendation {
  title: string;
  description?: string;
  action?: string;
}

export interface QuestionAnalysisItem {
  type: string; // e.g. 'mcq', 'shortAnswer'
  difficulty?: "easy" | "medium" | "hard";
  marks?: number;
  issues?: string[];
}

export interface ExamAnalysisReport {
  overallDifficulty?: "easy" | "medium" | "hard";
  breakdown?: {
    easy: number;
    medium: number;
    hard: number;
  };
  questionAnalysis?: QuestionAnalysisItem[];
  recommendations?: AnalysisRecommendation[];
  summary?: string;
}

// File Integration Types
export interface FileContent {
  fileId: string;
  fileName: string;
  content: string;
  mimeType: string;
  fileSize: number;
  chunks?: DocumentChunk[];
}

export interface DocumentChunk {
  id: string;
  content: string;
  metadata: {
    page?: number;
    section?: string;
    startIndex: number;
    endIndex: number;
    chunkType?: string;
    wordCount?: number;
  };
  embedding?: number[];
}

// Vector Store Types
export interface VectorStoreDocument {
  id: string;
  content: string;
  metadata: {
    fileId: string;
    chunkId: string;
    page?: number;
    section?: string;
    timestamp: string;
  };
  embedding: number[];
}

export interface VectorSearchResult {
  id: string;
  score: number;
  content: string;
  metadata: any;
}

// AI Assistant Session Types
export interface AIAssistantSession {
  id: string;
  fileId: string;
  userId: string;
  tenantId: string;
  createdAt: Date;
  updatedAt: Date;
  status: "active" | "completed" | "failed";
  metadata: {
    fileName: string;
    questionCount: number;
    lastActivity: Date;
  };
}

// Error Types
export interface SmartQuestionError {
  code: string;
  message: string;
  details?: any;
  timestamp: string;
}

// Configuration Types
export interface SmartQuestionConfig {
  openai: {
    model: string;
    temperature: number;
    maxTokens: number;
  };
  vectorstore: {
    indexName: string;
    namespace: string;
    topK: number;
  };
  processing: {
    chunkSize: number;
    chunkOverlap: number;
    maxRetries: number;
  };
}

// Question Categorization Types
export interface QuestionCategorizationRequest {
  questions: Array<{
    id: string;
    type: string;
    question: string;
    marks: number;
    difficulty?: string;
  }>;
}

export interface TopicBreakdown {
  topic: string;
  percentage: number;
  questionCount: number;
  totalMarks: number;
}

export interface QuestionCategorizationResponse {
  topics: TopicBreakdown[];
  totalMarks: number;
  totalQuestions: number;
}
