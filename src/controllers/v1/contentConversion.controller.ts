import { Request, Response, NextFunction } from "express";
import {
  contentConversionService,
  ConvertContentRequest,
} from "../../services/contentConversion.service";
import { ContentConversionType } from "../../utils/contentConversionPrompts";
import { storageApiService } from "../../services/storageApi.service";

/**
 * Convert content based on conversion type
 */
export const convertContent = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    console.error(
      "🎯 [CONTROLLER] /content-conversion/convert endpoint called"
    );
    console.error(
      "📥 [CONTROLLER] Request body:",
      JSON.stringify(req.body, null, 2)
    );

    // Pass auth token to storage API for secure downloads
    const authToken = req.headers.authorization;
    if (authToken) {
      storageApiService.setAuthToken(authToken.replace("Bearer ", ""));
      console.error("✅ [CONTROLLER] Auth token set for storage API");
    } else {
      console.error("⚠️ [CONTROLLER] No authorization token provided");
    }

    // **CRITICAL**: Log the RAW request body BEFORE extraction
    console.error("🔍 [CONTROLLER] ========== RAW REQUEST BODY ==========");
    console.error(
      "🔍 [CONTROLLER] req.body (raw):",
      JSON.stringify(req.body, null, 2)
    );
    console.error(
      "🔍 [CONTROLLER] req.body keys:",
      Object.keys(req.body || {})
    );
    console.error(
      "🔍 [CONTROLLER] req.body.customPrompt (direct access):",
      req.body?.customPrompt
    );
    console.error(
      "🔍 [CONTROLLER] req.body.customPrompt type:",
      typeof req.body?.customPrompt
    );
    console.error("🔍 [CONTROLLER] ======================================");

    // **CRITICAL**: Check for customPrompt in multiple possible locations
    let customPrompt =
      req.body?.customPrompt ||
      req.body?.custom_prompt ||
      req.body?.prompt ||
      req.body?.instruction ||
      req.body?.instructions ||
      req.query?.customPrompt ||
      req.query?.custom_prompt;

    const { fileId, conversionType, options } = req.body;

    // Debug: Log what was extracted
    console.error("🔍 [CONTROLLER] ========== EXTRACTED VALUES ==========");
    console.error("🔍 [CONTROLLER] Extracted from request body:", {
      fileId,
      conversionType,
      customPrompt: customPrompt || "❌ NOT PROVIDED IN REQUEST",
      customPromptType: typeof customPrompt,
      customPromptValue: customPrompt,
      customPromptTrimmed: customPrompt?.trim() || "N/A",
      options: options || "NOT PROVIDED IN REQUEST",
      hasCustomPrompt: !!customPrompt,
      customPromptLength: customPrompt?.length || 0,
      // Check all possible locations
      checkedLocations: {
        "req.body.customPrompt": req.body?.customPrompt,
        "req.body.custom_prompt": req.body?.custom_prompt,
        "req.body.prompt": req.body?.prompt,
        "req.body.instruction": req.body?.instruction,
        "req.body.instructions": req.body?.instructions,
        "req.query.customPrompt": req.query?.customPrompt,
        "req.query.custom_prompt": req.query?.custom_prompt,
      },
      fullExtractedObject: JSON.stringify(
        { fileId, conversionType, customPrompt, options },
        null,
        2
      ),
    });
    console.error("🔍 [CONTROLLER] ======================================");

    if (!fileId) {
      return res.status(400).json({
        error: "fileId is required",
      });
    }

    if (!conversionType) {
      return res.status(400).json({
        error: "conversionType is required",
      });
    }

    // Validate conversion type
    const validTypes: ContentConversionType[] = [
      "generatePresentationOrPDF",
      "generateSessions",
      "generateVideoScript",
    ];

    if (!validTypes.includes(conversionType)) {
      return res.status(400).json({
        error: `conversionType must be one of: ${validTypes.join(", ")}`,
      });
    }

    const request: ConvertContentRequest = {
      fileId,
      conversionType,
      customPrompt,
      options,
    };

    // **CRITICAL**: Log the request object BEFORE passing to service
    console.error(
      "🔍 [CONTROLLER] ========== REQUEST OBJECT TO SERVICE =========="
    );
    console.error(
      "🔍 [CONTROLLER] Request object:",
      JSON.stringify(request, null, 2)
    );
    console.error(
      "🔍 [CONTROLLER] Request.customPrompt:",
      request.customPrompt || "❌ NOT PROVIDED"
    );
    console.error(
      "🔍 [CONTROLLER] Request.customPrompt type:",
      typeof request.customPrompt
    );
    console.error(
      "🔍 [CONTROLLER] =================================================="
    );

    const result = await contentConversionService.convertContent(request);

    // Log final JSON response
    console.error(
      "📋 [CONTROLLER] FINAL CONVERSION RESULT JSON:",
      JSON.stringify(
        {
          conversionType: result.conversionType,
          fileId: result.fileId,
          hasDownloadLink: !!result.downloadLink,
          downloadLink: result.downloadLink,
          generatedFileId: result.generatedFileId,
          resultPreview: result.result
            ? {
                title: result.result.title,
                hasSlides: !!(
                  result.result.slides && Array.isArray(result.result.slides)
                ),
                slidesCount: result.result.slides?.length || 0,
                hasChapters: !!(
                  result.result.chapters &&
                  Array.isArray(result.result.chapters)
                ),
                chaptersCount: result.result.chapters?.length || 0,
                hasVideoChapters: !!(
                  result.result.videoChapters &&
                  Array.isArray(result.result.videoChapters)
                ),
                videoChaptersCount: result.result.videoChapters?.length || 0,
              }
            : null,
          createdAt: result.createdAt,
        },
        null,
        2
      )
    );

    // Log full result JSON (for debugging)
    console.error(
      "📋 [CONTROLLER] FULL RESULT JSON:",
      JSON.stringify(result, null, 2)
    );

    return res.status(200).json({
      success: true,
      data: result,
    });
  } catch (error: any) {
    // Log actual error details
    console.error("❌ [CONTROLLER ERROR]:", {
      message: error.message,
      stack: error.stack,
      code: error.code,
      status: error.status,
      statusCode: error.statusCode,
      response: error.response?.data,
    });

    // Check if it's an authentication error
    if (
      error.message?.includes("Authentication failed") ||
      error.message?.toLowerCase().includes("access token") ||
      error.message?.toLowerCase().includes("unauthorized") ||
      error.response?.status === 401
    ) {
      return res.status(401).json({
        error:
          "Authentication failed. Please refresh your access token and try again.",
      });
    }

    // Return generic error to client
    return res.status(500).json({
      error:
        "An error occurred while converting the content. Please try again.",
    });
  }
};
