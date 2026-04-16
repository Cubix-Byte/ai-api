import { DocumentChunk } from "../types/smartQuestion.types";
import mammoth from "mammoth";

/**
 * Custom error classes for file processing
 */
export class FileProcessingError extends Error {
  constructor(
    message: string,
    public code: string,
    public originalError?: any
  ) {
    super(message);
    this.name = "FileProcessingError";
  }
}

export class UnsupportedFileTypeError extends FileProcessingError {
  constructor(mimeType: string) {
    super(`Unsupported file type: ${mimeType}`, "UNSUPPORTED_FILE_TYPE");
  }
}

export class TextExtractionError extends FileProcessingError {
  constructor(fileType: string, originalError?: any) {
    super(
      `Failed to extract text from ${fileType}`,
      "TEXT_EXTRACTION_FAILED",
      originalError
    );
  }
}

export class ChunkingError extends FileProcessingError {
  constructor(originalError?: any) {
    super("Failed to chunk text content", "CHUNKING_FAILED", originalError);
  }
}

/**
 * Unified file processing service for text extraction and chunking
 * Handles PDF, DOCX, and text files with optimized chunking for question generation
 */
export class FileProcessingService {
  private readonly SUPPORTED_TYPES = [
    "application/pdf",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    "application/msword",
    "text/plain",
    "text/markdown",
  ];

  private readonly MAX_FILE_SIZE = 50 * 1024 * 1024; // 50MB
  private readonly MIN_CHUNK_SIZE = 100;
  private readonly MAX_CHUNK_SIZE = 5000;

  /**
   * Extract text from file buffer based on MIME type with comprehensive error handling
   */
  async extractTextFromBuffer(
    buffer: Buffer,
    mimeType: string
  ): Promise<string> {
    try {
      // Validate file type
      if (!this.validateFileType(mimeType)) {
        throw new UnsupportedFileTypeError(mimeType);
      }

      // Validate file size
      if (buffer.length > this.MAX_FILE_SIZE) {
        throw new FileProcessingError(
          `File too large: ${buffer.length} bytes (max: ${this.MAX_FILE_SIZE})`,
          "FILE_TOO_LARGE"
        );
      }

      // Validate buffer is not empty
      if (buffer.length === 0) {
        throw new FileProcessingError("File is empty", "EMPTY_FILE");
      }

      let extractedText: string;

      if (mimeType === "application/pdf") {
        extractedText = await this.extractTextFromPDF(buffer);
      } else if (
        mimeType ===
          "application/vnd.openxmlformats-officedocument.wordprocessingml.document" ||
        mimeType === "application/msword"
      ) {
        extractedText = await this.extractTextFromDOCX(buffer);
      } else if (mimeType.startsWith("text/")) {
        extractedText = buffer.toString("utf-8");
      } else {
        throw new UnsupportedFileTypeError(mimeType);
      }

      // Validate extracted text
      if (!extractedText || extractedText.trim().length === 0) {
        throw new FileProcessingError(
          "No text content found in file",
          "NO_TEXT_CONTENT"
        );
      }

      return this.cleanTextContent(extractedText);
    } catch (error: any) {
      if (error instanceof FileProcessingError) {
        throw error;
      }
      console.error("Error extracting text from buffer:", error.message);
      throw new TextExtractionError(mimeType, error);
    }
  }

  /**
   * Extract text from PDF buffer using pdf-parse with error handling
   */
  private async extractTextFromPDF(buffer: Buffer): Promise<string> {
    try {
      // Use require for CommonJS compatibility with older pdf-parse version
      const pdfParse = require("pdf-parse");
      const data = await pdfParse(buffer);
      if (!data.text) {
        throw new Error("PDF contains no extractable text");
      }
      return this.cleanTextContent(data.text);
    } catch (error: any) {
      console.error("PDF extraction error:", error);
      throw new TextExtractionError("PDF", error);
    }
  }

  /**
   * Extract text from DOCX buffer using mammoth with error handling
   */
  private async extractTextFromDOCX(buffer: Buffer): Promise<string> {
    try {
      const result = await mammoth.extractRawText({ buffer });
      if (!result.value) {
        throw new Error("DOCX contains no extractable text");
      }
      return this.cleanTextContent(result.value);
    } catch (error: any) {
      console.error("DOCX extraction error:", error);
      throw new TextExtractionError("DOCX", error);
    }
  }

  /**
   * Clean and normalize text content for better processing
   */
  private cleanTextContent(content: string): string {
    return content
      .replace(/\r\n/g, "\n") // Normalize line endings
      .replace(/\r/g, "\n") // Handle old Mac line endings
      .replace(/\n{3,}/g, "\n\n") // Reduce multiple newlines to double
      .replace(/[ \t]+/g, " ") // Normalize whitespace
      .replace(/\u00A0/g, " ") // Replace non-breaking spaces
      .replace(/[\u2000-\u206F]/g, " ") // Replace various Unicode spaces
      .trim();
  }

  /**
   * Chunk text content into smaller pieces optimized for question generation
   * Uses paragraph-based chunking with intelligent boundaries and error handling
   */
  chunkTextContent(
    content: string,
    chunkSize: number = 2000,
    overlap: number = 300
  ): DocumentChunk[] {
    try {
      // Validate input parameters
      if (!content || content.trim().length === 0) {
        throw new ChunkingError(new Error("Content is empty"));
      }

      if (chunkSize < this.MIN_CHUNK_SIZE || chunkSize > this.MAX_CHUNK_SIZE) {
        throw new ChunkingError(
          new Error(
            `Invalid chunk size: ${chunkSize}. Must be between ${this.MIN_CHUNK_SIZE} and ${this.MAX_CHUNK_SIZE}`
          )
        );
      }

      if (overlap < 0 || overlap >= chunkSize) {
        throw new ChunkingError(
          new Error(
            `Invalid overlap: ${overlap}. Must be between 0 and ${
              chunkSize - 1
            }`
          )
        );
      }

      const chunks: DocumentChunk[] = [];

      // Clean and normalize the content
      const cleanContent = this.cleanTextContent(content);

      // Split by paragraphs first, then by sentences if needed
      const paragraphs = cleanContent
        .split(/\n\s*\n/)
        .filter((p) => p.trim().length > 0);

      if (paragraphs.length === 0) {
        throw new ChunkingError(new Error("No paragraphs found in content"));
      }

      let currentChunk = "";
      let chunkId = 0;
      let startIndex = 0;

      for (const paragraph of paragraphs) {
        const trimmedParagraph = paragraph.trim();

        // If adding this paragraph would exceed chunk size, finalize current chunk
        if (
          currentChunk.length + trimmedParagraph.length > chunkSize &&
          currentChunk.length > 0
        ) {
          chunks.push({
            id: `chunk_${chunkId}`,
            content: currentChunk.trim(),
            metadata: {
              startIndex,
              endIndex: startIndex + currentChunk.length,
              chunkType: "paragraph",
              wordCount: currentChunk.split(/\s+/).length,
            },
          });

          startIndex += currentChunk.length - overlap;
          currentChunk = trimmedParagraph;
          chunkId++;
        } else {
          currentChunk += (currentChunk ? "\n\n" : "") + trimmedParagraph;
        }
      }

      // Add the last chunk if it has content
      if (currentChunk.trim().length > 0) {
        chunks.push({
          id: `chunk_${chunkId}`,
          content: currentChunk.trim(),
          metadata: {
            startIndex,
            endIndex: startIndex + currentChunk.length,
            chunkType: "paragraph",
            wordCount: currentChunk.split(/\s+/).length,
          },
        });
      }

      if (chunks.length === 0) {
        throw new ChunkingError(new Error("No chunks created from content"));
      }

      return chunks;
    } catch (error: any) {
      if (error instanceof ChunkingError) {
        throw error;
      }
      console.error("Chunking error:", error);
      throw new ChunkingError(error);
    }
  }

  /**
   * Process file for question generation with optimized chunking
   */
  async processFileForQuestionGeneration(
    buffer: Buffer,
    mimeType: string,
    fileName: string,
    fileSize: number
  ): Promise<{
    content: string;
    chunks: DocumentChunk[];
    metadata: {
      fileName: string;
      fileSize: number;
      mimeType: string;
      totalChunks: number;
      totalWords: number;
    };
  }> {
    try {
      // Extract text content
      const content = await this.extractTextFromBuffer(buffer, mimeType);

      // Create optimized chunks for question generation
      const chunks = this.chunkTextContent(content, 2000, 300);

      return {
        content,
        chunks,
        metadata: {
          fileName,
          fileSize,
          mimeType,
          totalChunks: chunks.length,
          totalWords: content.split(/\s+/).length,
        },
      };
    } catch (error: any) {
      console.error("Error processing file for question generation:", error);
      throw new Error(`Failed to process file: ${error.message}`);
    }
  }

  /**
   * Validate file type for question generation
   */
  validateFileType(mimeType: string): boolean {
    return this.SUPPORTED_TYPES.includes(mimeType);
  }

  /**
   * Get file type from filename
   */
  getFileTypeFromName(fileName: string): string {
    const lowerName = fileName.toLowerCase();
    if (lowerName.endsWith(".pdf")) return "pdf";
    if (lowerName.endsWith(".docx")) return "docx";
    if (lowerName.endsWith(".doc")) return "doc";
    if (lowerName.endsWith(".txt")) return "txt";
    if (lowerName.endsWith(".md")) return "markdown";
    return "unknown";
  }

  /**
   * Estimate processing time based on file size and type
   */
  estimateProcessingTime(fileSize: number, mimeType: string): number {
    // Base processing time in milliseconds
    let baseTime = 1000; // 1 second base

    // Add time based on file size (roughly 1ms per KB)
    baseTime += Math.floor(fileSize / 1024);

    // Add extra time for complex formats
    if (mimeType === "application/pdf") {
      baseTime += 2000; // PDFs take longer to parse
    } else if (mimeType.includes("wordprocessingml")) {
      baseTime += 1500; // DOCX files take moderate time
    }

    return Math.min(baseTime, 30000); // Cap at 30 seconds
  }
}

// Export singleton instance
export const fileProcessingService = new FileProcessingService();
