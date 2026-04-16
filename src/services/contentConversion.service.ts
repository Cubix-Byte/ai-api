import OpenAI from "openai";
import PDFDocument from "pdfkit";
import PptxGenJS from "pptxgenjs";
import fs from "fs";
import path from "path";
import os from "os";
import { storageApiService } from "./storageApi.service";
import { fileProcessingService } from "./fileProcessing.service";
import {
  ContentConversionType,
  getContentConversionPrompt,
} from "../utils/contentConversionPrompts";

const openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });

// Simple in-memory cache for recently generated content (valid for 1 hour)
interface CachedConversion {
  fileId: string;
  conversionType: ContentConversionType;
  result: any;
  timestamp: number;
}

const conversionCache = new Map<string, CachedConversion>();
const CACHE_TTL = 60 * 60 * 1000; // 1 hour

// Helper function to get cache key
function getCacheKey(
  fileId: string,
  conversionType: ContentConversionType
): string {
  return `${fileId}:${conversionType}`;
}

// Helper function to get cached conversion
function getCachedConversion(
  fileId: string,
  conversionType: ContentConversionType
): any | null {
  const key = getCacheKey(fileId, conversionType);
  const cached = conversionCache.get(key);

  if (!cached) return null;

  // Check if cache is still valid
  const age = Date.now() - cached.timestamp;
  if (age > CACHE_TTL) {
    conversionCache.delete(key);
    return null;
  }

  console.error("✅ [CACHE HIT] Using cached conversion:", {
    fileId,
    conversionType,
    age: `${Math.round(age / 1000)}s ago`,
  });

  return cached.result;
}

// Helper function to cache conversion
function cacheConversion(
  fileId: string,
  conversionType: ContentConversionType,
  result: any
): void {
  const key = getCacheKey(fileId, conversionType);
  conversionCache.set(key, {
    fileId,
    conversionType,
    result,
    timestamp: Date.now(),
  });

  console.error("💾 [CACHE STORE] Cached conversion:", {
    fileId,
    conversionType,
  });
}

export interface ConvertContentRequest {
  fileId: string;
  conversionType: ContentConversionType;
  customPrompt?: string;
  options?: {
    outputFormat?: "presentation" | "pdf";
    style?: "academic" | "business" | "creative" | "minimal";
    includeImages?: boolean;
    slideCount?: number;
  };
  // NEW: Flag to indicate this is only for generating a download link
  downloadOnly?: boolean;
}

export interface ConversionResult {
  fileId: string;
  conversionType: ContentConversionType;
  result: any;
  downloadLink?: string;
  generatedFileId?: string;
  createdAt: Date;
}

export class ContentConversionService {
  /**
   * Check if custom prompt is ONLY requesting a download link (no content generation)
   */
  private isDownloadOnlyRequest(customPrompt?: string): boolean {
    console.error("🔍 [DOWNLOAD CHECK] isDownloadOnlyRequest called:", {
      customPrompt: customPrompt || "NOT PROVIDED",
      customPromptLength: customPrompt?.length || 0,
    });

    if (!customPrompt) {
      console.error("❌ [DOWNLOAD CHECK] No customPrompt provided");
      return false;
    }

    const lowerPrompt = customPrompt.toLowerCase().trim();
    console.error("🔍 [DOWNLOAD CHECK] Checking keywords in prompt:", {
      lowerPrompt: lowerPrompt.substring(0, 100),
    });

    // Check for explicit download-only keywords
    const downloadOnlyKeywords = [
      "downloadable link",
      "download link",
      "create download",
      "generate download",
      "export pdf",
      "export pptx",
      "export ppt", // Added: for PowerPoint export
      "export to pdf",
      "export to pptx",
      "export to ppt", // Added: for PowerPoint export
      "convert to pdf",
      "convert to pptx",
      "convert to ppt", // Added: for PowerPoint export
      "give me pdf",
      "give me pptx",
      "give me ppt", // Added: for PowerPoint export
    ];

    return downloadOnlyKeywords.some((keyword) =>
      lowerPrompt.includes(keyword)
    );
  }

  /**
   * Detect what content type to use for download (sessions, video scripts, or presentation)
   */
  private detectDownloadContentType(
    fileId: string,
    customPrompt?: string
  ): ContentConversionType | null {
    // Priority order: sessions > video scripts > presentation

    // Check cache for existing conversions
    const sessionCache = getCachedConversion(fileId, "generateSessions");
    const videoCache = getCachedConversion(fileId, "generateVideoScript");
    const presentationCache = getCachedConversion(
      fileId,
      "generatePresentationOrPDF"
    );

    // If prompt mentions "session" or "learning", prefer sessions
    if (
      customPrompt?.toLowerCase().includes("session") ||
      customPrompt?.toLowerCase().includes("learning")
    ) {
      if (sessionCache) return "generateSessions";
    }

    // If prompt mentions "video" or "script", prefer video scripts
    if (
      customPrompt?.toLowerCase().includes("video") ||
      customPrompt?.toLowerCase().includes("script")
    ) {
      if (videoCache) return "generateVideoScript";
    }

    // Otherwise, use priority order
    if (sessionCache) return "generateSessions";
    if (videoCache) return "generateVideoScript";
    if (presentationCache) return "generatePresentationOrPDF";

    return null;
  }

  /**
   * Check if custom prompt or options request a downloadable link
   */
  private shouldCreateDownloadableLink(
    customPrompt?: string,
    options?: ConvertContentRequest["options"]
  ): boolean {
    console.error("🔍 [DOWNLOAD CHECK] shouldCreateDownloadableLink called:", {
      hasCustomPrompt: !!customPrompt,
      customPrompt: customPrompt || "NOT PROVIDED",
      hasOptions: !!options,
      optionsFull: JSON.stringify(options || {}).substring(0, 300),
      optionsOutputFormat: options?.outputFormat || "NOT PROVIDED",
      optionsOutputFormatType: typeof options?.outputFormat,
    });

    // If outputFormat is specified in options, always generate download link
    if (options?.outputFormat) {
      console.error(
        "✅ [DOWNLOAD CHECK] outputFormat specified in options, will generate download link:",
        {
          outputFormat: options.outputFormat,
          outputFormatType: typeof options.outputFormat,
        }
      );
      return true;
    }

    if (!customPrompt) return false;
    const lowerPrompt = customPrompt.toLowerCase();

    const explicitDownloadKeywords = [
      "downloadable link",
      "download link",
      "downloadable",
      "export",
      "download",
      "get download",
      "create download",
      "provide download",
      "give download",
      "send download",
      "share download",
    ];

    return explicitDownloadKeywords.some((keyword) =>
      lowerPrompt.includes(keyword)
    );
  }

  /**
   * Detect file format from custom prompt (pdf, pptx, ppt, txt)
   */
  private detectFileFormatFromPrompt(
    customPrompt?: string,
    optionsFormat?: string
  ): "pdf" | "pptx" | "txt" {
    console.error("🔍 [FORMAT DETECT] detectFileFormatFromPrompt called:", {
      customPrompt: customPrompt || "NOT PROVIDED",
      optionsFormat: optionsFormat || "NOT PROVIDED",
      optionsFormatType: typeof optionsFormat,
      optionsFormatLower: optionsFormat?.toLowerCase?.() || "N/A",
      optionsFormatString: optionsFormat ? String(optionsFormat) : "N/A",
      optionsFormatTrimmed: optionsFormat
        ? String(optionsFormat).trim()
        : "N/A",
    });

    // CRITICAL: Prioritize optionsFormat if provided
    if (optionsFormat) {
      // Normalize optionsFormat to lowercase for comparison
      const normalizedOptionsFormat = String(optionsFormat)
        .toLowerCase()
        .trim();

      console.error("🔍 [FORMAT DETECT] Checking optionsFormat:", {
        original: optionsFormat,
        normalized: normalizedOptionsFormat,
        type: typeof optionsFormat,
      });

      // Check for PPTX formats (case-insensitive) - use includes for flexible matching
      const isPPTXFormat =
        normalizedOptionsFormat === "presentation" ||
        normalizedOptionsFormat === "pptx" ||
        normalizedOptionsFormat === "ppt" ||
        normalizedOptionsFormat === "powerpoint" ||
        normalizedOptionsFormat.includes("presentation") ||
        normalizedOptionsFormat.includes("pptx") ||
        (normalizedOptionsFormat.includes("ppt") &&
          !normalizedOptionsFormat.includes("pdf"));

      if (isPPTXFormat) {
        console.error("✅ [FORMAT DETECT] PPTX format from optionsFormat:", {
          original: optionsFormat,
          normalized: normalizedOptionsFormat,
          matched: true,
        });
        return "pptx";
      }

      // Check for PDF format (case-insensitive)
      const isPDFFormat =
        normalizedOptionsFormat === "pdf" ||
        normalizedOptionsFormat.includes("pdf");

      if (isPDFFormat) {
        console.error("✅ [FORMAT DETECT] PDF format from optionsFormat:", {
          original: optionsFormat,
          normalized: normalizedOptionsFormat,
          matched: true,
        });
        return "pdf";
      }

      // If optionsFormat is provided but not recognized, log error
      console.error("❌ [FORMAT DETECT] Unrecognized optionsFormat value:", {
        optionsFormat,
        normalized: normalizedOptionsFormat,
        type: typeof optionsFormat,
      });
    }

    if (customPrompt) {
      const lowerPrompt = customPrompt.toLowerCase();
      console.error("🔍 [FORMAT DETECT] Analyzing customPrompt:", {
        lowerPrompt: lowerPrompt.substring(0, 150),
      });

      // Check for PowerPoint formats (order matters - check specific before general)
      if (
        lowerPrompt.includes(".pptx") ||
        lowerPrompt.includes("pptx") ||
        lowerPrompt.includes("powerpoint")
      ) {
        return "pptx";
      }

      // Check for .ppt or "ppt" as a word (with word boundaries)
      // Also check for "export ppt", "generate ppt", "create ppt", etc.
      const pptPatterns = [
        /\.ppt\b/i, // .ppt extension
        /\bppt\b/i, // "ppt" as a word
        /\bexport\s+ppt\b/i, // "export ppt"
        /\bgenerate\s+ppt\b/i, // "generate ppt"
        /\bcreate\s+ppt\b/i, // "create ppt"
        /\bdownload\s+ppt\b/i, // "download ppt"
        /\bppt\s+for/i, // "ppt for" (e.g., "export ppt for session")
        /\bppt\s+of/i, // "ppt of"
        /\bpresentation\b/i, // "presentation"
      ];

      if (pptPatterns.some((pattern) => pattern.test(lowerPrompt))) {
        console.error(
          "✅ [FORMAT DETECT] PPT/PPTX format detected from prompt"
        );
        return "pptx";
      }

      // Check for PDF format
      if (lowerPrompt.includes(".pdf") || lowerPrompt.includes("pdf")) {
        console.error("✅ [FORMAT DETECT] PDF format detected from prompt");
        return "pdf";
      }
    }

    // If optionsFormat was provided but not recognized, log warning
    if (optionsFormat) {
      console.error(
        "⚠️ [FORMAT DETECT] Unrecognized optionsFormat, defaulting to PDF:",
        {
          optionsFormat,
          optionsFormatType: typeof optionsFormat,
        }
      );
    } else {
      console.error("⚠️ [FORMAT DETECT] No format detected, defaulting to PDF");
    }
    return "pdf"; // Default to PDF
  }

  /**
   * Convert presentation JSON to formatted text content
   */
  private convertPresentationToTextContent(presentationData: any): string {
    let content = "";

    // Add title
    if (presentationData.title) {
      content += `# ${presentationData.title}\n\n`;
    }

    // Add slides
    if (presentationData.slides && Array.isArray(presentationData.slides)) {
      presentationData.slides.forEach((slide: any, index: number) => {
        content += `\n---\n\n## Slide ${index + 1}`;

        if (slide.chapter) {
          content += ` - ${slide.chapter}`;
        }

        if (slide.slideTitle) {
          content += `: ${slide.slideTitle}`;
        }

        content += "\n\n";

        if (Array.isArray(slide.content)) {
          slide.content.forEach((item: string) => {
            content += `- ${item}\n`;
          });
        }

        content += "\n";
      });
    }

    return content;
  }

  /**
   * Convert presentation JSON to PDF Buffer
   */
  private convertPresentationToPDF(presentationData: any): Promise<Buffer> {
    return new Promise((resolve, reject) => {
      try {
        const doc = new PDFDocument({
          margin: 50,
          size: "A4",
        });

        const buffers: Buffer[] = [];
        doc.on("data", buffers.push.bind(buffers));
        doc.on("end", () => {
          const pdfBuffer = Buffer.concat(buffers);
          resolve(pdfBuffer);
        });
        doc.on("error", reject);

        // Add title
        if (presentationData.title) {
          doc.fontSize(24).font("Helvetica-Bold").text(presentationData.title, {
            align: "center",
          });
          doc.moveDown(2);
        }

        // Add slides
        if (presentationData.slides && Array.isArray(presentationData.slides)) {
          presentationData.slides.forEach((slide: any, index: number) => {
            if (index > 0) {
              doc.addPage();
            }

            // Slide number and chapter
            let slideHeader = `Slide ${index + 1}`;
            if (slide.chapter) {
              slideHeader += ` - ${slide.chapter}`;
            }
            doc.fontSize(18).font("Helvetica-Bold").text(slideHeader);
            doc.moveDown(0.5);

            // Slide title
            if (slide.slideTitle) {
              doc.fontSize(16).font("Helvetica-Bold").text(slide.slideTitle);
              doc.moveDown(0.5);
            }

            // Slide content
            if (Array.isArray(slide.content)) {
              doc.fontSize(12).font("Helvetica");
              slide.content.forEach((item: string) => {
                doc.text(`  • ${item}`);
                doc.moveDown(0.3);
              });
            }
          });
        }

        doc.end();
      } catch (error: any) {
        reject(error);
      }
    });
  }

  /**
   * Convert presentation JSON to PowerPoint (.pptx) Buffer
   */
  private async convertPresentationToPPTX(
    presentationData: any
  ): Promise<Buffer> {
    try {
      const pptx = new PptxGenJS();

      // Set presentation properties
      if (presentationData.title) {
        pptx.author = "AI Content Generator";
        pptx.company = "Cognify";
        pptx.title = presentationData.title;
        pptx.subject = "Generated Presentation";
      }

      // Add slides
      if (presentationData.slides && Array.isArray(presentationData.slides)) {
        presentationData.slides.forEach((slide: any, index: number) => {
          const pptxSlide = pptx.addSlide();

          // Slide title
          let slideTitle = `Slide ${index + 1}`;
          if (slide.chapter) {
            slideTitle += ` - ${slide.chapter}`;
          }
          if (slide.slideTitle) {
            slideTitle = slide.slideTitle;
          }

          pptxSlide.addText(slideTitle, {
            x: 0.5,
            y: 0.5,
            w: 9,
            h: 1,
            fontSize: 28,
            bold: true,
            color: "363636",
            align: "left",
          });

          // Slide content
          if (Array.isArray(slide.content)) {
            let yPos = 2;
            slide.content.forEach((item: string) => {
              pptxSlide.addText(item, {
                x: 1,
                y: yPos,
                w: 8,
                h: 0.5,
                fontSize: 16,
                color: "000000",
                bullet: true,
                align: "left",
              });
              yPos += 0.6;
            });
          }
        });
      }

      const pptxBuffer = await pptx.write({ outputType: "nodebuffer" });
      return pptxBuffer as Buffer;
    } catch (error: any) {
      console.error("❌ [PPTX] Error generating PowerPoint:", error);
      throw new Error(`Failed to generate PowerPoint: ${error.message}`);
    }
  }

  /**
   * Convert sessions data to formatted text content
   */
  private convertSessionsToTextContent(sessionsData: any): string {
    let content = "";

    // Add title
    if (sessionsData.title) {
      content += `# ${sessionsData.title}\n\n`;
    }

    // Add chapters and sessions
    if (sessionsData.chapters && Array.isArray(sessionsData.chapters)) {
      sessionsData.chapters.forEach((chapter: any, chapterIndex: number) => {
        content += `\n---\n\n## Chapter ${chapterIndex + 1}: ${
          chapter.chapterTitle || `Chapter ${chapterIndex + 1}`
        }\n\n`;

        if (chapter.chapterSummary) {
          content += `${chapter.chapterSummary}\n\n`;
        }

        // Add sessions
        if (chapter.sessions && Array.isArray(chapter.sessions)) {
          chapter.sessions.forEach((session: any, sessionIndex: number) => {
            content += `\n### Session ${sessionIndex + 1}: ${
              session.title || `Session ${sessionIndex + 1}`
            }\n\n`;

            if (session.duration) {
              content += `**Duration:** ${session.duration}\n\n`;
            }

            if (
              session.learningObjectives &&
              Array.isArray(session.learningObjectives)
            ) {
              content += `**Learning Objectives:**\n`;
              session.learningObjectives.forEach((obj: string) => {
                content += `- ${obj}\n`;
              });
              content += "\n";
            }

            if (session.topicsCovered && Array.isArray(session.topicsCovered)) {
              content += `**Topics Covered:**\n`;
              session.topicsCovered.forEach((topic: string) => {
                content += `- ${topic}\n`;
              });
              content += "\n";
            }
          });
        }
      });
    }

    return content;
  }

  /**
   * Convert sessions data to PDF Buffer
   */
  private convertSessionsToPDF(sessionsData: any): Promise<Buffer> {
    return new Promise((resolve, reject) => {
      try {
        const doc = new PDFDocument({
          margin: 50,
          size: "A4",
        });

        const buffers: Buffer[] = [];
        doc.on("data", buffers.push.bind(buffers));
        doc.on("end", () => {
          const pdfBuffer = Buffer.concat(buffers);
          resolve(pdfBuffer);
        });
        doc.on("error", reject);

        // Add title page
        if (sessionsData.title || sessionsData.totalChapters) {
          doc
            .fontSize(24)
            .font("Helvetica-Bold")
            .text(sessionsData.title || "Learning Sessions", {
              align: "center",
            });
          if (sessionsData.totalChapters) {
            doc.moveDown(1);
            doc
              .fontSize(14)
              .font("Helvetica")
              .text(`Total Chapters: ${sessionsData.totalChapters}`, {
                align: "center",
              });
          }
          doc.addPage();
        }

        // Add chapters and sessions
        if (sessionsData.chapters && Array.isArray(sessionsData.chapters)) {
          sessionsData.chapters.forEach(
            (chapter: any, chapterIndex: number) => {
              // Add chapter title
              doc.addPage();
              doc
                .fontSize(18)
                .font("Helvetica-Bold")
                .text(
                  `Chapter ${chapterIndex + 1}: ${
                    chapter.chapterTitle || `Chapter ${chapterIndex + 1}`
                  }`,
                  { align: "left" }
                );
              doc.moveDown(1);

              if (chapter.chapterSummary) {
                doc
                  .fontSize(12)
                  .font("Helvetica")
                  .text(chapter.chapterSummary, {
                    align: "left",
                  });
                doc.moveDown(1);
              }

              // Add sessions
              if (chapter.sessions && Array.isArray(chapter.sessions)) {
                chapter.sessions.forEach(
                  (session: any, sessionIndex: number) => {
                    doc.moveDown(1);
                    doc
                      .fontSize(16)
                      .font("Helvetica-Bold")
                      .text(
                        `Session ${sessionIndex + 1}: ${
                          session.title || `Session ${sessionIndex + 1}`
                        }`,
                        { align: "left" }
                      );
                    doc.moveDown(0.5);

                    if (session.duration) {
                      doc
                        .fontSize(11)
                        .font("Helvetica")
                        .text(`Duration: ${session.duration}`, {
                          align: "left",
                        });
                      doc.moveDown(0.5);
                    }

                    if (
                      session.learningObjectives &&
                      Array.isArray(session.learningObjectives)
                    ) {
                      doc
                        .fontSize(12)
                        .font("Helvetica-Bold")
                        .text("Learning Objectives:", { align: "left" });
                      session.learningObjectives.forEach((obj: string) => {
                        doc
                          .fontSize(11)
                          .font("Helvetica")
                          .text(`  • ${obj}`, { align: "left" });
                      });
                      doc.moveDown(0.5);
                    }

                    if (
                      session.topicsCovered &&
                      Array.isArray(session.topicsCovered)
                    ) {
                      doc
                        .fontSize(12)
                        .font("Helvetica-Bold")
                        .text("Topics Covered:", { align: "left" });
                      session.topicsCovered.forEach((topic: string) => {
                        doc
                          .fontSize(11)
                          .font("Helvetica")
                          .text(`  • ${topic}`, { align: "left" });
                      });
                      doc.moveDown(0.5);
                    }

                    // Add Activities
                    if (
                      session.activities &&
                      Array.isArray(session.activities)
                    ) {
                      doc
                        .fontSize(12)
                        .font("Helvetica-Bold")
                        .text("Activities:", { align: "left" });
                      session.activities.forEach((activity: any) => {
                        if (activity.type) {
                          doc
                            .fontSize(11)
                            .font("Helvetica-Bold")
                            .text(`  ${activity.type}:`, { align: "left" });
                        }
                        if (activity.description) {
                          doc
                            .fontSize(11)
                            .font("Helvetica")
                            .text(`    ${activity.description}`, {
                              align: "left",
                            });
                        }
                      });
                      doc.moveDown(0.5);
                    }

                    // Add Assessment
                    if (session.assessment) {
                      doc
                        .fontSize(12)
                        .font("Helvetica-Bold")
                        .text("Assessment:", { align: "left" });
                      if (session.assessment.type) {
                        doc
                          .fontSize(11)
                          .font("Helvetica-Bold")
                          .text(`  Type: ${session.assessment.type}`, {
                            align: "left",
                          });
                      }
                      if (session.assessment.description) {
                        doc
                          .fontSize(11)
                          .font("Helvetica")
                          .text(`  ${session.assessment.description}`, {
                            align: "left",
                          });
                      }
                      doc.moveDown(0.5);
                    }

                    // Add Key Takeaways
                    if (
                      session.keyTakeaways &&
                      Array.isArray(session.keyTakeaways)
                    ) {
                      doc
                        .fontSize(12)
                        .font("Helvetica-Bold")
                        .text("Key Takeaways:", { align: "left" });
                      session.keyTakeaways.forEach((takeaway: string) => {
                        doc
                          .fontSize(11)
                          .font("Helvetica")
                          .text(`  • ${takeaway}`, { align: "left" });
                      });
                      doc.moveDown(0.5);
                    }

                    // Add page break between sessions
                    doc.moveDown(1);
                  }
                );
              }
            }
          );
        }

        // Add Recommendations section if available
        if (sessionsData.recommendations) {
          doc.addPage();
          doc
            .fontSize(18)
            .font("Helvetica-Bold")
            .text("Recommendations", { align: "left" });
          doc.moveDown(1);

          if (sessionsData.recommendations.totalSessionsSuggested) {
            doc
              .fontSize(12)
              .font("Helvetica-Bold")
              .text(
                `Total Sessions Suggested: ${sessionsData.recommendations.totalSessionsSuggested}`,
                { align: "left" }
              );
            doc.moveDown(0.5);
          }

          if (sessionsData.recommendations.estimatedTotalDuration) {
            doc
              .fontSize(12)
              .font("Helvetica-Bold")
              .text(
                `Estimated Total Duration: ${sessionsData.recommendations.estimatedTotalDuration}`,
                { align: "left" }
              );
            doc.moveDown(0.5);
          }

          if (
            sessionsData.recommendations.topicsNeedingMorePractice &&
            Array.isArray(
              sessionsData.recommendations.topicsNeedingMorePractice
            )
          ) {
            doc
              .fontSize(12)
              .font("Helvetica-Bold")
              .text("Topics Needing More Practice:", { align: "left" });
            sessionsData.recommendations.topicsNeedingMorePractice.forEach(
              (topic: string) => {
                doc
                  .fontSize(11)
                  .font("Helvetica")
                  .text(`  • ${topic}`, { align: "left" });
              }
            );
          }
        }

        doc.end();
      } catch (error: any) {
        reject(error);
      }
    });
  }

  /**
   * Convert sessions data to PowerPoint (.pptx) Buffer
   */
  private async convertSessionsToPPTX(sessionsData: any): Promise<Buffer> {
    try {
      const pptx = new PptxGenJS();

      // Set presentation properties
      if (sessionsData.title) {
        pptx.author = "AI Content Generator";
        pptx.company = "Cognify";
        pptx.title = sessionsData.title;
        pptx.subject = "Learning Sessions";
      }

      // Add chapters and sessions as slides
      if (sessionsData.chapters && Array.isArray(sessionsData.chapters)) {
        sessionsData.chapters.forEach((chapter: any, chapterIndex: number) => {
          // Add chapter title slide
          const chapterSlide = pptx.addSlide();
          chapterSlide.addText(
            `Chapter ${chapterIndex + 1}: ${
              chapter.chapterTitle || `Chapter ${chapterIndex + 1}`
            }`,
            {
              x: 0.5,
              y: 2,
              w: 9,
              h: 1.5,
              fontSize: 24,
              bold: true,
              color: "363636",
              align: "center",
            }
          );

          if (chapter.chapterSummary) {
            chapterSlide.addText(chapter.chapterSummary, {
              x: 0.5,
              y: 3.5,
              w: 9,
              h: 1,
              fontSize: 14,
              color: "000000",
              align: "left",
            });
          }

          // Add session slides
          if (chapter.sessions && Array.isArray(chapter.sessions)) {
            chapter.sessions.forEach((session: any, sessionIndex: number) => {
              const sessionSlide = pptx.addSlide();

              // Session title
              sessionSlide.addText(
                `Session ${sessionIndex + 1}: ${
                  session.title || `Session ${sessionIndex + 1}`
                }`,
                {
                  x: 0.5,
                  y: 0.5,
                  w: 9,
                  h: 0.8,
                  fontSize: 22,
                  bold: true,
                  color: "363636",
                  align: "left",
                }
              );

              let yPos = 1.8;

              if (session.duration) {
                sessionSlide.addText(`Duration: ${session.duration}`, {
                  x: 0.7,
                  y: yPos,
                  w: 8.6,
                  h: 0.4,
                  fontSize: 12,
                  color: "000000",
                  align: "left",
                });
                yPos += 0.6;
              }

              if (
                session.learningObjectives &&
                Array.isArray(session.learningObjectives)
              ) {
                sessionSlide.addText("Learning Objectives:", {
                  x: 0.7,
                  y: yPos,
                  w: 8.6,
                  h: 0.4,
                  fontSize: 14,
                  bold: true,
                  color: "000000",
                  align: "left",
                });
                yPos += 0.5;

                session.learningObjectives.forEach((obj: string) => {
                  sessionSlide.addText(obj, {
                    x: 1,
                    y: yPos,
                    w: 8.3,
                    h: 0.4,
                    fontSize: 12,
                    color: "000000",
                    bullet: true,
                    align: "left",
                  });
                  yPos += 0.5;
                });
              }

              // Add Topics Covered
              if (
                session.topicsCovered &&
                Array.isArray(session.topicsCovered) &&
                yPos < 6.5
              ) {
                sessionSlide.addText("Topics Covered:", {
                  x: 0.7,
                  y: yPos,
                  w: 8.6,
                  h: 0.4,
                  fontSize: 14,
                  bold: true,
                  color: "000000",
                  align: "left",
                });
                yPos += 0.5;

                session.topicsCovered.forEach((topic: string) => {
                  if (yPos < 7) {
                    sessionSlide.addText(topic, {
                      x: 1,
                      y: yPos,
                      w: 8.3,
                      h: 0.4,
                      fontSize: 12,
                      color: "000000",
                      bullet: true,
                      align: "left",
                    });
                    yPos += 0.5;
                  }
                });
              }

              // Add Activities (on new slide if needed)
              if (
                session.activities &&
                Array.isArray(session.activities) &&
                session.activities.length > 0
              ) {
                let currentSlide = sessionSlide;
                if (yPos > 6.5) {
                  // Create new slide for activities
                  currentSlide = pptx.addSlide();
                  currentSlide.addText(
                    `Session ${sessionIndex + 1}: ${
                      session.title || `Session ${sessionIndex + 1}`
                    } - Activities`,
                    {
                      x: 0.5,
                      y: 0.5,
                      w: 9,
                      h: 0.8,
                      fontSize: 20,
                      bold: true,
                      color: "363636",
                      align: "left",
                    }
                  );
                  yPos = 1.8;
                } else {
                  currentSlide.addText("Activities:", {
                    x: 0.7,
                    y: yPos,
                    w: 8.6,
                    h: 0.4,
                    fontSize: 14,
                    bold: true,
                    color: "000000",
                    align: "left",
                  });
                  yPos += 0.5;
                }
                session.activities.forEach((activity: any) => {
                  if (yPos > 7) {
                    // Need new slide
                    currentSlide = pptx.addSlide();
                    currentSlide.addText(
                      `Session ${sessionIndex + 1}: ${
                        session.title || `Session ${sessionIndex + 1}`
                      } - Activities (cont.)`,
                      {
                        x: 0.5,
                        y: 0.5,
                        w: 9,
                        h: 0.8,
                        fontSize: 20,
                        bold: true,
                        color: "363636",
                        align: "left",
                      }
                    );
                    yPos = 1.8;
                  }

                  const activityText = activity.type
                    ? `${activity.type}: ${activity.description || ""}`
                    : activity.description || "";
                  currentSlide.addText(activityText, {
                    x: 1,
                    y: yPos,
                    w: 8.3,
                    h: 0.5,
                    fontSize: 11,
                    color: "000000",
                    bullet: true,
                    align: "left",
                  });
                  yPos += 0.6;
                });
              }

              // Add Assessment
              if (session.assessment) {
                let assessmentSlide = sessionSlide;
                if (yPos > 6.5) {
                  assessmentSlide = pptx.addSlide();
                  assessmentSlide.addText(
                    `Session ${sessionIndex + 1}: ${
                      session.title || `Session ${sessionIndex + 1}`
                    } - Assessment`,
                    {
                      x: 0.5,
                      y: 0.5,
                      w: 9,
                      h: 0.8,
                      fontSize: 20,
                      bold: true,
                      color: "363636",
                      align: "left",
                    }
                  );
                  yPos = 1.8;
                } else {
                  assessmentSlide.addText("Assessment:", {
                    x: 0.7,
                    y: yPos,
                    w: 8.6,
                    h: 0.4,
                    fontSize: 14,
                    bold: true,
                    color: "000000",
                    align: "left",
                  });
                  yPos += 0.5;
                }

                const assessmentText = session.assessment.type
                  ? `Type: ${session.assessment.type}\n${
                      session.assessment.description || ""
                    }`
                  : session.assessment.description || "";
                assessmentSlide.addText(assessmentText, {
                  x: 1,
                  y: yPos,
                  w: 8.3,
                  h: 1,
                  fontSize: 12,
                  color: "000000",
                  align: "left",
                });
                yPos += 1.2;
              }

              // Add Key Takeaways
              if (
                session.keyTakeaways &&
                Array.isArray(session.keyTakeaways) &&
                session.keyTakeaways.length > 0
              ) {
                let takeawaysSlide = sessionSlide;
                if (yPos > 6.5) {
                  takeawaysSlide = pptx.addSlide();
                  takeawaysSlide.addText(
                    `Session ${sessionIndex + 1}: ${
                      session.title || `Session ${sessionIndex + 1}`
                    } - Key Takeaways`,
                    {
                      x: 0.5,
                      y: 0.5,
                      w: 9,
                      h: 0.8,
                      fontSize: 20,
                      bold: true,
                      color: "363636",
                      align: "left",
                    }
                  );
                  yPos = 1.8;
                } else {
                  takeawaysSlide.addText("Key Takeaways:", {
                    x: 0.7,
                    y: yPos,
                    w: 8.6,
                    h: 0.4,
                    fontSize: 14,
                    bold: true,
                    color: "000000",
                    align: "left",
                  });
                  yPos += 0.5;
                }

                session.keyTakeaways.forEach((takeaway: string) => {
                  if (yPos > 7) {
                    takeawaysSlide = pptx.addSlide();
                    takeawaysSlide.addText(
                      `Session ${sessionIndex + 1}: ${
                        session.title || `Session ${sessionIndex + 1}`
                      } - Key Takeaways (cont.)`,
                      {
                        x: 0.5,
                        y: 0.5,
                        w: 9,
                        h: 0.8,
                        fontSize: 20,
                        bold: true,
                        color: "363636",
                        align: "left",
                      }
                    );
                    yPos = 1.8;
                  }

                  takeawaysSlide.addText(takeaway, {
                    x: 1,
                    y: yPos,
                    w: 8.3,
                    h: 0.4,
                    fontSize: 12,
                    color: "000000",
                    bullet: true,
                    align: "left",
                  });
                  yPos += 0.5;
                });
              }
            });
          }
        });
      }

      const pptxBuffer = await pptx.write({ outputType: "nodebuffer" });
      return pptxBuffer as Buffer;
    } catch (error: any) {
      console.error(
        "❌ [PPTX] Error generating PowerPoint from sessions:",
        error
      );
      throw new Error(
        `Failed to generate PowerPoint from sessions: ${error.message}`
      );
    }
  }

  /**
   * Convert video script data to formatted text content
   */
  private convertVideoScriptToTextContent(videoScriptData: any): string {
    let content = "";

    // Add title
    if (videoScriptData.title) {
      content += `# ${videoScriptData.title}\n\n`;
    }

    // Add video chapters and scenes
    if (
      videoScriptData.videoChapters &&
      Array.isArray(videoScriptData.videoChapters)
    ) {
      videoScriptData.videoChapters.forEach(
        (chapter: any, chapterIndex: number) => {
          content += `\n---\n\n## Chapter ${chapterIndex + 1}: ${
            chapter.chapterTitle || `Chapter ${chapterIndex + 1}`
          }\n\n`;

          if (chapter.summary) {
            content += `${chapter.summary}\n\n`;
          }

          // Add scenes
          if (chapter.scenes && Array.isArray(chapter.scenes)) {
            chapter.scenes.forEach((scene: any, sceneIndex: number) => {
              content += `\n### Scene ${sceneIndex + 1}: ${
                scene.sceneTitle || `Scene ${sceneIndex + 1}`
              }\n\n`;

              if (scene.duration) {
                content += `**Duration:** ${scene.duration}\n\n`;
              }

              if (scene.voiceOverScript) {
                content += `**Voice Over Script:**\n${scene.voiceOverScript}\n\n`;
              }

              if (
                scene.visualSuggestions &&
                Array.isArray(scene.visualSuggestions)
              ) {
                content += `**Visual Suggestions:**\n`;
                scene.visualSuggestions.forEach((visual: string) => {
                  content += `- ${visual}\n`;
                });
                content += "\n";
              }

              if (scene.onScreenText && Array.isArray(scene.onScreenText)) {
                content += `**On-Screen Text:**\n`;
                scene.onScreenText.forEach((text: string) => {
                  content += `- ${text}\n`;
                });
                content += "\n";
              }

              if (scene.tone) {
                content += `**Tone:** ${scene.tone}\n\n`;
              }
            });
          }
        }
      );
    }

    return content;
  }

  /**
   * Convert video script data to PDF Buffer
   */
  private convertVideoScriptToPDF(videoScriptData: any): Promise<Buffer> {
    return new Promise((resolve, reject) => {
      try {
        const doc = new PDFDocument({
          margin: 50,
          size: "A4",
        });

        const buffers: Buffer[] = [];
        doc.on("data", buffers.push.bind(buffers));
        doc.on("end", () => {
          const pdfBuffer = Buffer.concat(buffers);
          resolve(pdfBuffer);
        });
        doc.on("error", reject);

        // Add title
        if (videoScriptData.title) {
          doc.fontSize(20).font("Helvetica-Bold").text(videoScriptData.title, {
            align: "center",
          });
          doc.moveDown(2);
        }

        // Add video chapters and scenes
        if (
          videoScriptData.videoChapters &&
          Array.isArray(videoScriptData.videoChapters)
        ) {
          videoScriptData.videoChapters.forEach(
            (chapter: any, chapterIndex: number) => {
              // Add chapter title
              doc.addPage();
              doc
                .fontSize(18)
                .font("Helvetica-Bold")
                .text(
                  `Chapter ${chapterIndex + 1}: ${
                    chapter.chapterTitle || `Chapter ${chapterIndex + 1}`
                  }`,
                  { align: "left" }
                );
              doc.moveDown(1);

              if (chapter.summary) {
                doc.fontSize(12).font("Helvetica").text(chapter.summary, {
                  align: "left",
                });
                doc.moveDown(1);
              }

              // Add scenes
              if (chapter.scenes && Array.isArray(chapter.scenes)) {
                chapter.scenes.forEach((scene: any, sceneIndex: number) => {
                  doc.moveDown(1);
                  doc
                    .fontSize(16)
                    .font("Helvetica-Bold")
                    .text(
                      `Scene ${sceneIndex + 1}: ${
                        scene.sceneTitle || `Scene ${sceneIndex + 1}`
                      }`,
                      { align: "left" }
                    );
                  doc.moveDown(0.5);

                  if (scene.duration) {
                    doc
                      .fontSize(11)
                      .font("Helvetica")
                      .text(`Duration: ${scene.duration}`, {
                        align: "left",
                      });
                    doc.moveDown(0.5);
                  }

                  if (scene.voiceOverScript) {
                    doc
                      .fontSize(12)
                      .font("Helvetica-Bold")
                      .text("Voice Over Script:", {
                        align: "left",
                      });
                    doc
                      .fontSize(11)
                      .font("Helvetica")
                      .text(scene.voiceOverScript, {
                        align: "left",
                      });
                    doc.moveDown(0.5);
                  }

                  if (
                    scene.visualSuggestions &&
                    Array.isArray(scene.visualSuggestions)
                  ) {
                    doc
                      .fontSize(12)
                      .font("Helvetica-Bold")
                      .text("Visual Suggestions:", {
                        align: "left",
                      });
                    scene.visualSuggestions.forEach((visual: string) => {
                      doc.fontSize(11).font("Helvetica").text(`  • ${visual}`, {
                        align: "left",
                      });
                    });
                    doc.moveDown(0.5);
                  }

                  if (scene.onScreenText && Array.isArray(scene.onScreenText)) {
                    doc
                      .fontSize(12)
                      .font("Helvetica-Bold")
                      .text("On-Screen Text:", {
                        align: "left",
                      });
                    scene.onScreenText.forEach((text: string) => {
                      doc.fontSize(11).font("Helvetica").text(`  • ${text}`, {
                        align: "left",
                      });
                    });
                    doc.moveDown(0.5);
                  }

                  if (scene.tone) {
                    doc
                      .fontSize(11)
                      .font("Helvetica")
                      .text(`Tone: ${scene.tone}`, {
                        align: "left",
                      });
                    doc.moveDown(0.5);
                  }
                });
              }
            }
          );
        }

        doc.end();
      } catch (error: any) {
        reject(error);
      }
    });
  }

  /**
   * Convert video script data to PowerPoint (.pptx) Buffer
   */
  private async convertVideoScriptToPPTX(
    videoScriptData: any
  ): Promise<Buffer> {
    try {
      const pptx = new PptxGenJS();

      // Set presentation properties
      if (videoScriptData.title) {
        pptx.author = "AI Content Generator";
        pptx.company = "Cognify";
        pptx.title = videoScriptData.title;
        pptx.subject = "Video Script";
      }

      // Add video chapters and scenes as slides
      if (
        videoScriptData.videoChapters &&
        Array.isArray(videoScriptData.videoChapters)
      ) {
        videoScriptData.videoChapters.forEach(
          (chapter: any, chapterIndex: number) => {
            // Add chapter title slide
            const chapterSlide = pptx.addSlide();
            chapterSlide.addText(
              `Chapter ${chapterIndex + 1}: ${
                chapter.chapterTitle || `Chapter ${chapterIndex + 1}`
              }`,
              {
                x: 0.5,
                y: 2,
                w: 9,
                h: 1.5,
                fontSize: 24,
                bold: true,
                color: "363636",
                align: "center",
              }
            );

            if (chapter.summary) {
              chapterSlide.addText(chapter.summary, {
                x: 0.5,
                y: 3.5,
                w: 9,
                h: 1,
                fontSize: 14,
                color: "000000",
                align: "left",
              });
            }

            // Add scene slides
            if (chapter.scenes && Array.isArray(chapter.scenes)) {
              chapter.scenes.forEach((scene: any, sceneIndex: number) => {
                const sceneSlide = pptx.addSlide();

                // Scene title
                sceneSlide.addText(
                  `Scene ${sceneIndex + 1}: ${
                    scene.sceneTitle || `Scene ${sceneIndex + 1}`
                  }`,
                  {
                    x: 0.5,
                    y: 0.5,
                    w: 9,
                    h: 0.8,
                    fontSize: 22,
                    bold: true,
                    color: "363636",
                    align: "left",
                  }
                );

                let yPos = 1.8;
                const content: string[] = [];

                if (scene.duration) {
                  content.push(`Duration: ${scene.duration}`);
                }

                if (scene.voiceOverScript) {
                  content.push("Voice Over Script:");
                  content.push(scene.voiceOverScript);
                }

                if (
                  scene.visualSuggestions &&
                  Array.isArray(scene.visualSuggestions)
                ) {
                  content.push("Visual Suggestions:");
                  scene.visualSuggestions.forEach((visual: string) => {
                    content.push(`  • ${visual}`);
                  });
                }

                if (scene.onScreenText && Array.isArray(scene.onScreenText)) {
                  content.push("On-Screen Text:");
                  scene.onScreenText.forEach((text: string) => {
                    content.push(`  • ${text}`);
                  });
                }

                if (scene.tone) {
                  content.push(`Tone: ${scene.tone}`);
                }

                // Add content to slide
                content.forEach((line: string) => {
                  sceneSlide.addText(line, {
                    x: 0.7,
                    y: yPos,
                    w: 8.6,
                    h: 0.4,
                    fontSize: 12,
                    color: "000000",
                    align: "left",
                    bullet: line.includes("•"),
                  });
                  yPos += 0.5;
                });
              });
            }
          }
        );
      }

      // Generate PowerPoint buffer
      const pptxBuffer = await pptx.write({ outputType: "nodebuffer" });
      return pptxBuffer as Buffer;
    } catch (error: any) {
      console.error(
        "❌ [PPTX] Error generating PowerPoint from video scripts:",
        error
      );
      throw new Error(
        `Failed to generate PowerPoint from video scripts: ${error.message}`
      );
    }
  }

  /**
   * Generate download link from existing cached content
   */
  private async generateDownloadLinkFromCache(
    fileId: string,
    contentType: ContentConversionType,
    cachedResult: any,
    customPrompt?: string,
    options?: ConvertContentRequest["options"]
  ): Promise<{ downloadLink: string; generatedFileId: string }> {
    console.error(
      "🔗 [DOWNLOAD] Generating download link from cached content:",
      {
        fileId,
        contentType,
      }
    );

    // Log what we're passing to format detection
    console.error("🔍 [DOWNLOAD] About to detect format:", {
      customPrompt: customPrompt || "NOT PROVIDED",
      optionsOutputFormat: options?.outputFormat || "NOT PROVIDED",
      optionsFull: JSON.stringify(options || {}).substring(0, 300),
      contentType,
    });

    const detectedFormat = this.detectFileFormatFromPrompt(
      customPrompt,
      options?.outputFormat
    );

    console.error("🔍 [FORMAT DETECTION RESULT]:", {
      detectedFormat,
      customPrompt: customPrompt || "NOT PROVIDED",
      customPromptLength: customPrompt?.length || 0,
      customPromptPreview: customPrompt?.substring(0, 200),
      optionsFormat: options?.outputFormat || "NOT PROVIDED",
      contentType,
      hasPptInPrompt: customPrompt?.toLowerCase().includes("ppt"),
      hasPptxInPrompt: customPrompt?.toLowerCase().includes("pptx"),
      hasPowerpointInPrompt: customPrompt?.toLowerCase().includes("powerpoint"),
      willGeneratePPTX: detectedFormat === "pptx",
      willGeneratePDF: detectedFormat === "pdf",
      willGenerateTXT: detectedFormat === "txt",
    });

    let fileExtension: string;
    let mimeType: string;

    if (detectedFormat === "pptx") {
      fileExtension = "pptx";
      mimeType =
        "application/vnd.openxmlformats-officedocument.presentationml.presentation";
    } else if (detectedFormat === "pdf") {
      fileExtension = "pdf";
      mimeType = "application/pdf";
    } else {
      // SAFEGUARD: If format detection failed but options.outputFormat was provided,
      // try to determine format from options.outputFormat directly
      if (options?.outputFormat) {
        const optionsFormatLower = String(options.outputFormat)
          .toLowerCase()
          .trim();
        console.error(
          "⚠️ [DOWNLOAD] Format detection returned unexpected value, but options.outputFormat was provided. Checking options.outputFormat directly:",
          {
            detectedFormat,
            optionsOutputFormat: options.outputFormat,
            optionsFormatLower,
          }
        );

        // Check if it's a PPTX format
        if (
          optionsFormatLower === "presentation" ||
          optionsFormatLower === "pptx" ||
          optionsFormatLower === "ppt" ||
          optionsFormatLower === "powerpoint" ||
          optionsFormatLower.includes("presentation") ||
          optionsFormatLower.includes("pptx") ||
          (optionsFormatLower.includes("ppt") &&
            !optionsFormatLower.includes("pdf"))
        ) {
          console.error(
            "✅ [DOWNLOAD] Detected PPTX from options.outputFormat, using PPTX:",
            {
              optionsOutputFormat: options.outputFormat,
            }
          );
          fileExtension = "pptx";
          mimeType =
            "application/vnd.openxmlformats-officedocument.presentationml.presentation";
        } else if (
          optionsFormatLower === "pdf" ||
          optionsFormatLower.includes("pdf")
        ) {
          console.error(
            "✅ [DOWNLOAD] Detected PDF from options.outputFormat, using PDF:",
            {
              optionsOutputFormat: options.outputFormat,
            }
          );
          fileExtension = "pdf";
          mimeType = "application/pdf";
        } else {
          // Unknown format, default to PDF
          console.error(
            "⚠️ [DOWNLOAD] Unknown options.outputFormat, defaulting to PDF:",
            {
              optionsOutputFormat: options.outputFormat,
            }
          );
          fileExtension = "pdf";
          mimeType = "application/pdf";
        }
      } else {
        console.error(
          "⚠️ [DOWNLOAD] Format detection returned unexpected value, defaulting to TXT:",
          {
            detectedFormat,
          }
        );
        fileExtension = "txt";
        mimeType = "text/plain";
      }
    }

    const title = cachedResult.title || "Generated Content";
    const sanitizedTitle = title.replace(/[^a-zA-Z0-9]/g, "_").substring(0, 50);
    const fileName = `${sanitizedTitle}.${fileExtension}`;

    console.error("📄 [DOWNLOAD] Generating file:", {
      format: detectedFormat,
      extension: fileExtension,
      mimeType,
      fileName,
      contentType,
    });

    let fileBuffer: Buffer;

    // Generate file based on content type
    if (contentType === "generateSessions") {
      if (detectedFormat === "pptx") {
        fileBuffer = await this.convertSessionsToPPTX(cachedResult);
      } else if (detectedFormat === "pdf") {
        fileBuffer = await this.convertSessionsToPDF(cachedResult);
      } else {
        const fileContent = this.convertSessionsToTextContent(cachedResult);
        fileBuffer = Buffer.from(fileContent, "utf-8");
      }
    } else if (contentType === "generateVideoScript") {
      if (detectedFormat === "pptx") {
        fileBuffer = await this.convertVideoScriptToPPTX(cachedResult);
      } else if (detectedFormat === "pdf") {
        fileBuffer = await this.convertVideoScriptToPDF(cachedResult);
      } else {
        const fileContent = this.convertVideoScriptToTextContent(cachedResult);
        fileBuffer = Buffer.from(fileContent, "utf-8");
      }
    } else {
      // generatePresentationOrPDF
      if (detectedFormat === "pptx") {
        fileBuffer = await this.convertPresentationToPPTX(cachedResult);
      } else if (detectedFormat === "pdf") {
        fileBuffer = await this.convertPresentationToPDF(cachedResult);
      } else {
        const fileContent = this.convertPresentationToTextContent(cachedResult);
        fileBuffer = Buffer.from(fileContent, "utf-8");
      }
    }

    const uploadResult =
      await storageApiService.createDownloadableLinkFromContent(
        fileBuffer,
        fileName,
        mimeType
      );

    let downloadLink: string;
    if (uploadResult.downloadUrl) {
      downloadLink = uploadResult.downloadUrl;
      if (downloadLink.includes("/download/public/")) {
        downloadLink = downloadLink.replace("/download/public/", "/d/");
      }
    } else {
      const storageBaseUrl =
        process.env.STORAGE_API_URL || "http://localhost:3004";
      downloadLink = `${storageBaseUrl}/storage/api/v1/files/d/${uploadResult.fileId}`;
    }

    console.error("✅ [DOWNLOAD] Download link created:", {
      fileId: uploadResult.fileId,
      downloadUrl: downloadLink?.substring(0, 100) + "...",
    });

    return {
      downloadLink,
      generatedFileId: uploadResult.fileId,
    };
  }

  /**
   * Ensure file is uploaded to OpenAI and has a vector store for file_search
   */
  private async ensureFileInVectorStore(
    fileId: string,
    fileBuffer: Buffer,
    fileName: string,
    mimeType: string
  ): Promise<string> {
    try {
      // Create a temporary file for OpenAI upload
      const tempPath = path.join(
        os.tmpdir(),
        `content_conversion_${Date.now()}_${Math.random()
          .toString(36)
          .substring(7)}_${fileName}`
      );
      fs.writeFileSync(tempPath, fileBuffer);
      console.error("✅ [VECTOR STORE] Temp file created:", tempPath);

      try {
        // Upload file to OpenAI
        console.error("📤 [VECTOR STORE] Uploading file to OpenAI...");
        const uploadedFile = await openai.files.create({
          file: fs.createReadStream(tempPath) as any,
          purpose: "assistants",
        });
        console.error("✅ [VECTOR STORE] File uploaded:", uploadedFile.id);

        // Wait for file to be processed
        console.error("⏳ [VECTOR STORE] Waiting for file processing...");
        let fileStatus = uploadedFile.status;
        let attempts = 0;
        const maxAttempts = 60;
        while (
          fileStatus !== "processed" &&
          fileStatus !== "error" &&
          attempts < maxAttempts
        ) {
          await new Promise((r) => setTimeout(r, 2000));
          const info = await openai.files.retrieve(uploadedFile.id);
          fileStatus = (info as any).status;
          attempts++;
          console.error(
            `⏳ [VECTOR STORE] File status: ${fileStatus} (${attempts}/${maxAttempts})`
          );
        }

        if (fileStatus === "error") {
          throw new Error("OpenAI file processing failed");
        }

        console.error("✅ [VECTOR STORE] File processed successfully");

        // Create vector store
        console.error("📤 [VECTOR STORE] Creating vector store...");
        const vectorStore = await openai.vectorStores.create({
          name: `Content Conversion: ${fileName}`,
          file_ids: [uploadedFile.id],
        });

        const vectorStoreId = vectorStore.id;
        console.error("✅ [VECTOR STORE] Vector store created:", vectorStoreId);

        // Wait for vector store to be ready
        console.error(
          "⏳ [VECTOR STORE] Waiting for vector store to be ready..."
        );
        let vsStatus = vectorStore.status as any;
        let vsAttempts = 0;
        const maxVS = 120;
        while (
          vsStatus !== "completed" &&
          vsStatus !== "expired" &&
          vsAttempts < maxVS
        ) {
          await new Promise((r) => setTimeout(r, 2000));
          const vsInfo = await openai.vectorStores.retrieve(vectorStoreId);
          vsStatus = (vsInfo as any).status;
          vsAttempts++;
          console.error(
            `⏳ [VECTOR STORE] Vector store status: ${vsStatus} (${vsAttempts}/${maxVS})`
          );
        }

        console.error("✅ [VECTOR STORE] Vector store ready:", vectorStoreId);
        return vectorStoreId;
      } finally {
        // Clean up temp file
        try {
          if (fs.existsSync(tempPath)) {
            fs.unlinkSync(tempPath);
          }
        } catch (error) {
          console.error("⚠️ [VECTOR STORE] Failed to delete temp file:", error);
        }
      }
    } catch (error: any) {
      console.error("❌ [VECTOR STORE] Error:", error);
      throw new Error(
        `Failed to ensure file in vector store: ${error.message}`
      );
    }
  }

  /**
   * Convert content based on the specified conversion type
   * MAIN ENTRY POINT - FIXED VERSION
   */
  async convertContent(
    request: ConvertContentRequest
  ): Promise<ConversionResult> {
    try {
      // **CRITICAL LOGGING**: Log the ENTIRE request object to see what's being received
      console.error("🔄 [CONVERT] ========== SERVICE ENTRY POINT ==========");
      console.error("🔄 [CONVERT] Full request object received:", {
        fileId: request.fileId,
        conversionType: request.conversionType,
        customPrompt: request.customPrompt || "❌ NOT PROVIDED",
        customPromptType: typeof request.customPrompt,
        customPromptLength: request.customPrompt?.length || 0,
        customPromptValue: request.customPrompt,
        customPromptTrimmed: request.customPrompt?.trim() || "N/A",
        hasCustomPrompt: !!request.customPrompt,
        downloadOnly: request.downloadOnly,
        hasOptions: !!request.options,
        optionsOutputFormat: request.options?.outputFormat || "NOT PROVIDED",
        optionsOutputFormatType: typeof request.options?.outputFormat,
        optionsFull: JSON.stringify(request.options || {}).substring(0, 200),
        optionsKeys: request.options ? Object.keys(request.options) : [],
        fullRequestStringified: JSON.stringify(request, null, 2).substring(
          0,
          1000
        ),
      });
      console.error("🔄 [CONVERT] ==========================================");

      // CRITICAL: Log if outputFormat is present
      if (request.options?.outputFormat) {
        console.error("✅ [CONVERT] options.outputFormat IS PRESENT:", {
          value: request.options.outputFormat,
          type: typeof request.options.outputFormat,
          stringValue: String(request.options.outputFormat),
          lowerValue: String(request.options.outputFormat).toLowerCase(),
        });
      } else {
        console.error("❌ [CONVERT] options.outputFormat IS NOT PRESENT");
      }

      // **FIX 1: Check if this is a download-only request**
      // Check both customPrompt AND options.outputFormat
      const isDownloadOnly =
        request.downloadOnly ||
        this.isDownloadOnlyRequest(request.customPrompt) ||
        !!request.options?.outputFormat; // If outputFormat is specified, treat as download request

      if (isDownloadOnly) {
        // Check if this is truly a download-only request or if user has a custom prompt
        // that requires regeneration
        const hasCustomInstructions =
          request.customPrompt &&
          request.customPrompt.trim() &&
          !this.isDownloadOnlyRequest(request.customPrompt);

        if (hasCustomInstructions) {
          console.error(
            "⚠️ [DOWNLOAD ONLY] Custom prompt detected that's NOT just for download - will regenerate:",
            {
              customPrompt: request.customPrompt,
              reason:
                "Custom prompt contains generation instructions, not just download request",
            }
          );
          // Continue to regeneration logic below
        } else {
          console.error(
            "📥 [DOWNLOAD ONLY] User only wants to download existing content"
          );

          // Detect which content type to use for download
          // If conversionType is provided, use it; otherwise detect from prompt/cache
          let contentType: ContentConversionType | null = null;

          if (request.conversionType) {
            // Use the provided conversionType if cached content exists
            const cachedForType = getCachedConversion(
              request.fileId,
              request.conversionType
            );
            if (cachedForType) {
              contentType = request.conversionType;
              console.error(
                "✅ [DOWNLOAD] Using provided conversionType:",
                contentType
              );
            }
          }

          // If not found, try to detect from prompt/cache
          if (!contentType) {
            contentType = this.detectDownloadContentType(
              request.fileId,
              request.customPrompt
            );
          }

          if (!contentType) {
            throw new Error(
              "No previously generated content found. Please generate sessions, video scripts, or presentation first before requesting a download link."
            );
          }

          // Get cached content
          const cachedResult = getCachedConversion(request.fileId, contentType);

          if (!cachedResult) {
            throw new Error(
              `No ${contentType} content found in cache. Please generate the content first.`
            );
          }

          console.error(
            "✅ [DOWNLOAD ONLY] Found cached content, generating download link"
          );

          // Generate download link from cached content
          const { downloadLink, generatedFileId } =
            await this.generateDownloadLinkFromCache(
              request.fileId,
              contentType,
              cachedResult,
              request.customPrompt,
              request.options
            );

          return {
            fileId: request.fileId,
            conversionType: contentType,
            result: cachedResult,
            downloadLink,
            generatedFileId,
            createdAt: new Date(),
          };
        }
      }

      // **CACHE DISABLED**: Always regenerate content for fresh results
      console.error(
        "🔄 [NO CACHE] Cache disabled - always generating fresh content"
      );

      // **ORIGINAL LOGIC: Generate new content**
      console.error("🤖 [GENERATE] Generating new content with OpenAI...");

      // 1. Get file metadata from storage API
      const fileMetadata = await storageApiService.getFileMetadata(
        request.fileId
      );
      if (fileMetadata.code !== 200 || !fileMetadata.data) {
        throw new Error("Failed to fetch file metadata");
      }

      const { fileName, mimeType } = fileMetadata.data;

      // 2. Download file content (needed for uploading to OpenAI)
      const fileBuffer = await storageApiService.downloadFileContent(
        request.fileId
      );

      // 3. Ensure file is uploaded to OpenAI and has a vector store
      // This will create/retrieve vector store for file_search tool
      const vectorStoreId = await this.ensureFileInVectorStore(
        request.fileId,
        fileBuffer,
        fileName,
        mimeType
      );

      // 4. Build prompt and generate with OpenAI
      // Get prompt with custom instructions integrated (if provided)
      // NOTE: We don't append document content - OpenAI will use file_search tool to retrieve it

      // **CRITICAL**: Log before calling getContentConversionPrompt
      console.error(
        "🔍 [PROMPT BUILD] Before calling getContentConversionPrompt:",
        {
          conversionType: request.conversionType,
          hasCustomPrompt: !!request.customPrompt,
          customPrompt: request.customPrompt || "NOT PROVIDED",
          customPromptType: typeof request.customPrompt,
          customPromptLength: request.customPrompt?.length || 0,
        }
      );

      let userPrompt = getContentConversionPrompt(
        request.conversionType,
        request.customPrompt
      );

      // **CRITICAL**: Log after calling getContentConversionPrompt
      console.error(
        "🔍 [PROMPT BUILD] After calling getContentConversionPrompt:",
        {
          promptLength: userPrompt.length,
          promptContainsCustomInstructions: userPrompt.includes(
            "USER CUSTOM INSTRUCTIONS"
          ),
          promptContainsCustomPrompt: request.customPrompt
            ? userPrompt.includes(request.customPrompt.substring(0, 50))
            : false,
          promptPreview: userPrompt.substring(0, 500),
          promptEnd: userPrompt.substring(userPrompt.length - 500),
        }
      );

      // Add instruction to use file_search for document content
      userPrompt += `\n\n---\n\n### 📘 DOCUMENT SOURCE\n\nDocument: ${fileName}\n\nUse the file_search tool to automatically retrieve and analyze the document content. The document has been uploaded and is accessible via the vector store.`;

      // **CRITICAL**: Log final prompt
      console.error("🔍 [PROMPT BUILD] Final userPrompt:", {
        totalLength: userPrompt.length,
        containsCustomPrompt: request.customPrompt
          ? userPrompt.includes(request.customPrompt.substring(0, 50))
          : false,
        containsCustomInstructions: userPrompt.includes(
          "USER CUSTOM INSTRUCTIONS"
        ),
        containsStrictRequirements: userPrompt.includes("STRICT REQUIREMENTS"),
        fullPrompt: userPrompt,
      });

      // Log the system prompt and user prompt being sent to OpenAI
      const systemPromptContent = this.getSystemPrompt(
        request.conversionType,
        request.options
      );

      console.error("📤 [OPENAI] Sending request to OpenAI:", {
        model: "gpt-4o-mini",
        api: "Responses API",
        conversionType: request.conversionType,
        hasCustomPrompt: !!request.customPrompt,
        customPrompt: request.customPrompt || "NOT PROVIDED",
        systemPromptLength: systemPromptContent.length,
        userPromptLength: userPrompt.length,
      });

      console.error("📤 [OPENAI] System Prompt:", systemPromptContent);
      console.error(
        "📤 [OPENAI] User Prompt (first 2000 chars):",
        userPrompt.substring(0, 2000)
      );
      console.error(
        "📤 [OPENAI] User Prompt (last 1000 chars):",
        userPrompt.substring(userPrompt.length - 1000)
      );

      // Log complete final prompt to file/console for debugging
      console.error("\n" + "=".repeat(80));
      console.error(
        "📋 [COMPLETE FINAL PROMPT TO OPENAI - GPT-5 RESPONSES API]"
      );
      console.error("=".repeat(80));
      console.error("\n🔹 SYSTEM PROMPT:\n");
      console.error(systemPromptContent);
      console.error("\n" + "-".repeat(80));
      console.error("\n🔹 USER PROMPT:\n");
      console.error(userPrompt);
      console.error("\n" + "=".repeat(80) + "\n");

      // Generate content with OpenAI using Responses API with GPT-5
      console.error("🚀 [OPENAI] Using Responses API with gpt-5 model");

      // Add explicit JSON instruction for gpt-5
      const jsonPrompt = `${userPrompt}\n\nIMPORTANT: You MUST respond with ONLY valid JSON matching the specified structure. Do NOT include any markdown formatting, explanations, or text outside the JSON object.`;

      // Use file_search tool with vector store for document retrieval
      const tools = [
        {
          type: "file_search" as const,
          vector_store_ids: [vectorStoreId],
        },
      ];

      console.error("🔍 [OPENAI] Using file_search tool with vector store:", {
        vectorStoreId,
        fileName,
      });

      const response = await openai.responses.create({
        model: "gpt-4o-mini",
        input: [
          {
            role: "system",
            content:
              systemPromptContent +
              "\n\nYou must respond with valid JSON only, no markdown formatting.",
          },
          {
            role: "user",
            content: jsonPrompt,
          },
        ],
        tools: tools as any,
        max_output_tokens: 16000,
        // Note: gpt-5 doesn't support temperature parameter
      });

      // Extract content from Responses API output
      console.error("🔍 [OPENAI] Debugging response structure:", {
        responseId: (response as any).id,
        status: (response as any).status,
        hasOutput: !!response.output,
        outputLength: response.output?.length,
        outputTypes: response.output?.map((item: any) => item.type),
        outputPreview: JSON.stringify(response.output).substring(0, 500),
      });

      const outputArray = response.output || [];

      // Find the message item (type === "message")
      let messageItem = outputArray.find(
        (item: any) => item.type === "message"
      );

      if (!messageItem) {
        console.error("❌ [OPENAI] No message item found in output:", {
          outputArray: JSON.stringify(outputArray).substring(0, 1000),
        });
        throw new Error("Failed to generate content - no message in response");
      }

      console.error("✅ [OPENAI] Found message item:", {
        messageType: messageItem.type,
        hasContent: !!(messageItem as any).content,
        contentType: Array.isArray((messageItem as any).content)
          ? "array"
          : typeof (messageItem as any).content,
        contentLength: Array.isArray((messageItem as any).content)
          ? (messageItem as any).content.length
          : "N/A",
      });

      const outputContent = (messageItem as any).content;
      const generatedContent = Array.isArray(outputContent)
        ? outputContent.map((item: any) => item.text || item).join("")
        : typeof outputContent === "string"
        ? outputContent
        : "";

      if (!generatedContent) {
        console.error("❌ [OPENAI] Empty content from gpt-5");
        throw new Error("Failed to generate content");
      }

      console.error("✅ [OPENAI] Response received:", {
        responseId: (response as any).id,
        contentLength: generatedContent.length,
        status: (response as any).status,
      });

      // Parse JSON response
      let parsedResult: any;
      try {
        parsedResult = JSON.parse(generatedContent);
      } catch (parseError) {
        const jsonMatch =
          generatedContent.match(/```(?:json)?\s*(\{[\s\S]*\})\s*```/) ||
          generatedContent.match(/(\{[\s\S]*\})/);
        if (jsonMatch) {
          parsedResult = JSON.parse(jsonMatch[1]);
        } else {
          throw new Error("Failed to parse JSON response from OpenAI");
        }
      }

      console.error("✅ [GENERATE] Content generated successfully");

      // Log what was actually generated and verify counts
      if (
        request.conversionType === "generateSessions" &&
        parsedResult.chapters
      ) {
        const actualChapterCount = parsedResult.chapters.length;
        const totalSessionsGenerated = parsedResult.chapters.reduce(
          (sum: number, chapter: any) => sum + (chapter.sessions?.length || 0),
          0
        );

        console.error("📊 [GENERATE] Session generation result:", {
          customPrompt: request.customPrompt || "NOT PROVIDED",
          totalChaptersInMetadata: parsedResult.totalChapters || "NOT PROVIDED",
          actualChapterCount,
          totalSessionsGenerated,
          chapterTitles: parsedResult.chapters.map((c: any) => c.chapterTitle),
        });

        // Log custom prompt compliance (for monitoring, but let OpenAI handle interpretation)
        if (request.customPrompt && request.customPrompt.trim()) {
          console.error(
            "✅ [GENERATE] Custom prompt was included in generation:",
            {
              customPrompt: request.customPrompt,
              actualChapterCount,
              totalSessionsGenerated,
              note: "OpenAI was instructed to follow custom prompt exactly",
            }
          );
        }

        // Fix totalChapters in result to match actual count
        if (parsedResult.totalChapters !== actualChapterCount) {
          console.error("⚠️ [GENERATE] Fixing totalChapters mismatch:", {
            metadataValue: parsedResult.totalChapters,
            actualValue: actualChapterCount,
          });
          parsedResult.totalChapters = actualChapterCount;
        }
      }

      // **CACHE DISABLED**: Store result for download-only requests
      // (Cache is only used for download-only scenarios, not for returning cached results)
      cacheConversion(request.fileId, request.conversionType, parsedResult);
      console.error(
        "💾 [CACHE STORE] Stored for download-only requests (not used for generation)"
      );

      // Check if download link is needed
      const shouldCreateLink = this.shouldCreateDownloadableLink(
        request.customPrompt,
        request.options
      );
      let downloadLink: string | undefined;
      let generatedFileId: string | undefined;

      if (shouldCreateLink) {
        const { downloadLink: link, generatedFileId: fileId } =
          await this.generateDownloadLinkFromCache(
            request.fileId,
            request.conversionType,
            parsedResult,
            request.customPrompt,
            request.options
          );
        downloadLink = link;
        generatedFileId = fileId;
      }

      return {
        fileId: request.fileId,
        conversionType: request.conversionType,
        result: parsedResult,
        downloadLink,
        generatedFileId,
        createdAt: new Date(),
      };
    } catch (error: any) {
      console.error("❌ [CONVERT ERROR]:", {
        message: error.message,
        stack: error.stack,
      });

      if (error.message.includes("401") || error.message.includes("token")) {
        throw new Error(
          "Authentication failed. Please refresh your access token and try again."
        );
      }

      throw new Error(
        "An error occurred while converting the content. Please try again."
      );
    }
  }

  /**
   * Get system prompt based on conversion type and options
   */
  private getSystemPrompt(
    conversionType: ContentConversionType,
    options?: ConvertContentRequest["options"]
  ): string {
    const basePrompts: Record<ContentConversionType, string> = {
      generatePresentationOrPDF:
        "You are an expert educational content designer and presentation specialist. You follow user instructions with 100% accuracy. If the user specifies exact numbers or requirements, you MUST follow them EXACTLY.",
      generateSessions:
        "You are an expert teacher and curriculum designer. Your PRIMARY responsibility is to follow user instructions with ABSOLUTE PRECISION, especially regarding the EXACT number of chapters and sessions requested. When a user specifies a number (e.g., '12 chapters', '3 sessions each', '40 minutes'), you MUST generate that EXACT number - not an approximation, not fewer, not more. Count your generated items before returning to ensure accuracy.",
      generateVideoScript:
        "You are a professional educational video scriptwriter. You follow user instructions with complete accuracy. If the user specifies exact numbers or requirements, you MUST follow them EXACTLY.",
    };

    let systemPrompt = basePrompts[conversionType];
    systemPrompt += "\n\n📋 OUTPUT FORMAT REQUIREMENT:";
    systemPrompt += "\n- You MUST return ONLY valid JSON.";
    systemPrompt +=
      "\n- Do not include any markdown formatting, comments, or extra text.";
    systemPrompt +=
      "\n- The JSON must be parseable and follow the exact structure specified.";

    systemPrompt += "\n\n🎯 QUANTITY REQUIREMENT (CRITICAL):";
    systemPrompt +=
      "\n- If the user specifies ANY NUMBER (e.g., '12 chapters', '15 sessions', '20 slides'), you MUST generate EXACTLY that number.";
    systemPrompt +=
      "\n- Count your generated items before returning to ensure accuracy.";
    systemPrompt += "\n- This is a MANDATORY requirement, not a suggestion.";
    systemPrompt +=
      "\n- Generating fewer or more items than requested is considered a FAILURE.";

    return systemPrompt;
  }
}

export const contentConversionService = new ContentConversionService();
