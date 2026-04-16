// Smart Grading Types - AI-powered exam grading

export interface GradingRequest {
  questionId: string;
  questionText: string;
  correctAnswer?: string | string[]; // Optional - only for MCQs/True-False
  explanation?: string;
  studentAnswer: string | string[];
  questionType:
    | "MCQs"
    | "Fill in the Blanks"
    | "True/False"
    | "Short Answers"
    | "Long Answers";
  maxMarks: number;
  difficulty?: "Easy" | "Medium" | "Hard";
  // File-based content (NEW)
  fileIds?: string[]; // File IDs from exam contents
  filePaths?: string[]; // S3 paths (alternative to fileIds)
  // Keep sourceContent as optional fallback
  sourceContent?: string; // Relevant excerpt from source files (fallback)
}

export interface QuestionGradingResult {
  questionId: string;
  marksObtained: number;
  maxMarks: number;
  isCorrect: boolean;
  feedback: string;
  gradingNotes?: string; // Explanation of marks awarded
  confidence?: number; // AI confidence in grading (0-1)
}

export interface GradingResponse {
  success: boolean;
  message: string;
  data?: QuestionGradingResult;
  error?: string;
}

export interface AttemptGradingRequest {
  attemptId: string;
  examId: string;
  questions: Array<{
    questionId: string;
    questionText: string;
    correctAnswer?: string | string[]; // Optional - only for objective questions
    explanation?: string;
    studentAnswer: string | string[];
    questionType: string;
    maxMarks: number;
    difficulty?: string;
    topic?: string; // Question topic for gap analysis
  }>;
  // File-based content (NEW)
  fileIds?: string[]; // File IDs from exam contents
  filePaths?: string[]; // S3 paths (alternative to fileIds)
  // Keep sourceContent as optional fallback
  sourceContent?: string; // Full exam source content (fallback)
  // Topic breakdown for gap analysis
  topicBreakdown?: Array<{
    topic: string;
    percentage: number;
    questionCount: number;
    totalMarks: number;
  }>;
}

export interface AttemptGradingResult {
  attemptId: string;
  totalMarksObtained: number;
  totalMarks: number;
  percentage: number;
  questionsGraded: number;
  results: QuestionGradingResult[];
  overallFeedback?: string;
  gapAnalysis?: string;
  weakTopics?: Array<{
    topic: string;
    performance: number;
    suggestions: string;
  }>;
}

export interface AttemptGradingResponse {
  success: boolean;
  message: string;
  data?: AttemptGradingResult;
  error?: string;
}

export interface GradingFeedback {
  marksObtained: number;
  isCorrect: boolean;
  feedback: string;
  gradingNotes?: string;
}

// Bulk grading request for multiple attempts
export interface BulkGradingRequest {
  examId: string;
  attemptIds?: string[]; // If empty, grade all submitted attempts
}

export interface BulkGradingResult {
  examId: string;
  totalAttempts: number;
  gradedAttempts: number;
  failedAttempts: number;
  results: Array<{
    attemptId: string;
    success: boolean;
    error?: string;
  }>;
}

export interface BulkGradingResponse {
  success: boolean;
  message: string;
  data?: BulkGradingResult;
  error?: string;
}

// Error types
export interface GradingError {
  code: string;
  message: string;
  details?: any;
  timestamp: string;
}
