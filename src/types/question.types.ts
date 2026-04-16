export interface Mcq {
  question: string;
  options: string[];
  answer: string;
}

export interface Subjective {
  question: string;
}

// export interface QuestionResult {
//   mcqs: Mcq[];
//   subjective: Subjective[];
// }
// ---------------- Types ----------------
export enum QuestionType {
  MCQ = "mcq",
  MCQS = "mcqs", // Multiple Choice Questions (plural)
  POLL = "poll",
  SUBJECTIVE = "subjective",
  OPEN = "open",
  FILL_IN_THE_BLANK = "fillInTheBlank", // Fill in the blank
  TRUE_FALSE = "trueFalse", // True/False
  SHORT_ANSWER = "shortAnswer", // Short Answer
  LONG_ANSWER = "longAnswer", // Long Answer
  MATCHING = "matching",
  BRAINSTORMING = "brainstorming",
}

export interface QuestionResult {
  mcq?: { question: string; options: string[]; answer: string }[];
  poll?: { question: string; options: string[] }[];
  subjective?: { question: string }[];
  open?: { question: string }[];
  matching?: { question: string; pairs: { left: string; right: string }[] }[];
  brainstorming?: { question: string }[];
}
