import axios, { AxiosInstance } from "axios";
import FormData from "form-data";
import { FileContent, DocumentChunk } from "../types/smartQuestion.types";
import { fileProcessingService } from "./fileProcessing.service";

export class StorageApiService {
  private client: AxiosInstance;
  private baseUrl: string;

  constructor() {
    this.baseUrl = process.env.STORAGE_API_URL || "http://localhost:3004";
    this.client = axios.create({
      baseURL: this.baseUrl,
      timeout: 30000,
      headers: {
        "Content-Type": "application/json",
      },
    });
  }

  /**
   * Set authentication token for requests
   */
  setAuthToken(token: string): void {
    console.log(
      "🔧 Debug: Setting auth token in storage service:",
      token.substring(0, 20) + "..."
    );
    this.client.defaults.headers.common["Authorization"] = `Bearer ${token}`;
    console.log(
      "🔧 Debug: Auth header set:",
      this.client.defaults.headers.common["Authorization"]?.substring(0, 30) +
        "..."
    );
  }

  /**
   * Clear authentication token
   */
  clearAuthToken(): void {
    delete this.client.defaults.headers.common["Authorization"];
  }

  /**
   * Return a presigned download link if the file exists and is accessible.
   * Returns null if the file is not found or not accessible.
   */
  async getDownloadLinkIfAvailable(fileId: string): Promise<string | null> {
    try {
      // Verify file exists and user has access
      const meta = await this.getFileMetadata(fileId);
      if (meta?.code !== 200 || !meta?.data) {
        console.error(
          "⚠️ File not accessible or not found for download link:",
          {
            fileId,
            metaCode: meta?.code,
          }
        );
        return null;
      }

      // Get presigned download URL
      const url = await this.getPresignedDownloadUrl(fileId);
      return url || null;
    } catch (err: any) {
      console.error("⚠️ Failed to get download link:", {
        fileId,
        message: err?.message,
      });
      return null;
    }
  }

  /**
   * Upload generated file content (e.g., PDF/PPT) to the storage API and return a downloadable link.
   * Converts base64 content to multipart/form-data format for the storage API.
   */
  async createDownloadableLinkFromContent(
    content: Buffer | string,
    fileName: string,
    mimeType: string
  ): Promise<{ fileId: string; downloadUrl: string }> {
    try {
      const contentBuffer =
        typeof content === "string" ? Buffer.from(content, "utf-8") : content;

      // Convert Buffer to multipart/form-data format
      const formData = new FormData();

      // Create a file-like object for multer
      formData.append("file", contentBuffer, {
        filename: fileName,
        contentType: mimeType,
      });

      // Add metadata
      formData.append("isPublic", "true");

      console.error("🔗 [UPLOAD] Uploading file as multipart/form-data:", {
        fileName,
        mimeType,
        size: contentBuffer.length,
      });

      // Upload using multipart/form-data
      const response = await this.client.post(
        "/storage/api/v1/files/upload",
        formData,
        {
          headers: {
            ...formData.getHeaders(),
            // Keep auth token
            Authorization: this.client.defaults.headers.common["Authorization"],
          },
        }
      );

      if (response?.data?.code !== 200 || !response?.data?.data) {
        throw new Error(
          `Upload failed with unexpected response: ${response?.data?.code}`
        );
      }

      console.error("📤 [UPLOAD] Full upload response:", {
        code: response.data?.code,
        hasData: !!response.data?.data,
        dataKeys: Object.keys(response.data?.data || {}),
        fullData: JSON.stringify(response.data?.data).substring(0, 500),
      });

      const fileId =
        response.data.data.fileId ||
        response.data.data.id ||
        response.data.data.file?._id ||
        response.data.data.file?.id;

      if (!fileId) {
        throw new Error("No fileId in upload response");
      }

      console.error("✅ [UPLOAD] File uploaded successfully, fileId:", fileId);

      // Check if upload response already has a downloadUrl (it shouldn't for our use case)
      if (response.data.data.downloadUrl) {
        console.error(
          "⚠️ [UPLOAD] Upload response already contains downloadUrl:",
          {
            downloadUrl: response.data.data.downloadUrl,
            isS3Url: response.data.data.downloadUrl?.includes("amazonaws.com"),
          }
        );
      }

      // Always use public endpoint to get presigned URL for public files
      let downloadUrl: string;
      try {
        console.error(
          "🔗 [UPLOAD] About to call getPublicPresignedDownloadUrl with fileId:",
          fileId
        );
        console.error(
          "🔗 [UPLOAD] This should hit: /storage/api/v1/files/download/public/" +
            fileId
        );

        downloadUrl = await this.getPublicPresignedDownloadUrl(fileId);

        console.error("✅ [UPLOAD] Got public S3 presigned URL:", {
          fileId,
          urlPreview: downloadUrl?.substring(0, 150) + "...",
          isS3Url:
            downloadUrl?.includes("amazonaws.com") ||
            downloadUrl?.includes("s3.") ||
            downloadUrl?.includes(".s3."),
        });

        // Verify it's actually an S3 URL
        if (
          !downloadUrl.includes("amazonaws.com") &&
          !downloadUrl.includes("s3.") &&
          !downloadUrl.includes(".s3.")
        ) {
          throw new Error("Got non-S3 URL from storage API");
        }
      } catch (publicUrlError: any) {
        console.error("❌ [UPLOAD] Failed to get public S3 presigned URL:", {
          error: publicUrlError.message,
          fileId,
        });
        // DO NOT fallback to endpoint URLs - they require auth
        // Instead, throw error with helpful message
        throw new Error(
          `Failed to create downloadable link: ${publicUrlError.message}. Please ensure the file is marked as public and S3 is configured correctly.`
        );
      }

      return { fileId, downloadUrl };
    } catch (error: any) {
      console.error("❌ Failed to create downloadable link from content:", {
        message: error?.message,
        status: error?.response?.status,
        statusText: error?.response?.statusText,
        data: error?.response?.data,
      });

      // Check for authentication errors
      if (
        error?.response?.status === 401 ||
        error?.message?.toLowerCase().includes("token") ||
        error?.message?.toLowerCase().includes("unauthorized")
      ) {
        throw new Error(
          "Authentication failed. Please refresh your access token and try again."
        );
      }

      throw new Error(
        "Failed to create a downloadable link for the generated file."
      );
    }
  }

  /**
   * Fetch file metadata from storage API
   */
  async getFileMetadata(fileId: string): Promise<any> {
    try {
      const response = await this.client.get(`/storage/api/v1/files/${fileId}`);
      return response.data;
    } catch (error: any) {
      console.error("Error fetching file metadata:", error);

      // Check for authentication errors first
      if (error.response?.status === 401) {
        throw new Error(
          "Authentication failed. Please refresh your access token and try again."
        );
      }

      // Extract detailed error information
      let errorMessage = "Unknown error";
      if (error.response) {
        // The request was made and the server responded with a status code
        // that falls out of the range of 2xx
        const status = error.response.status;
        const statusText = error.response.statusText;
        const data = error.response.data;

        errorMessage = `HTTP ${status} ${statusText}`;
        if (data?.message) {
          errorMessage += `: ${data.message}`;
        } else if (data?.error) {
          errorMessage += `: ${data.error}`;
        } else if (typeof data === "string") {
          errorMessage += `: ${data}`;
        }
      } else if (error.request) {
        // The request was made but no response was received
        errorMessage = `No response received from storage API. URL: ${this.baseUrl}/storage/api/v1/files/${fileId}`;
        if (error.code === "ECONNREFUSED") {
          errorMessage = `Connection refused. Storage API might be down at ${this.baseUrl}`;
        } else if (error.code === "ETIMEDOUT") {
          errorMessage = `Request timeout connecting to storage API at ${this.baseUrl}`;
        }
      } else {
        // Something happened in setting up the request that triggered an Error
        errorMessage = error.message || "Unknown error";
      }

      console.error("Detailed error:", {
        message: errorMessage,
        fileId,
        baseUrl: this.baseUrl,
        url: `${this.baseUrl}/storage/api/v1/files/${fileId}`,
        hasAuth: !!this.client.defaults.headers.common["Authorization"],
      });

      throw new Error(`Failed to fetch file metadata: ${errorMessage}`);
    }
  }

  /**
   * Download file content from S3 via storage API
   */
  async downloadFileContent(fileId: string): Promise<Buffer> {
    let lastError: any;
    const maxRetries = 2;
    
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      try {
        // Get fresh presigned URL on each attempt
        const presignedResponse = await this.client.get(
          `/storage/api/v1/files/download/${fileId}`
        );

        if (presignedResponse.data.code !== 200) {
          throw new Error("Failed to get download URL");
        }

        const downloadUrl = presignedResponse.data.data.downloadUrl;

        // Download file content using the presigned URL
        // Important: Use minimal headers to avoid invalidating the signature
        const response = await axios.get(downloadUrl, {
          responseType: "arraybuffer",
          timeout: 30000,
          // Don't add custom headers that might break S3 signature validation
          maxRedirects: 5,
        });

        // Check response status
        if (response.status === 403) {
          // 403 Forbidden - presigned URL might be invalid or expired
          if (attempt < maxRetries) {
            console.error(
              `⚠️ [STORAGE API] S3 returned 403 (attempt ${attempt + 1}/${maxRetries + 1}), retrying with fresh presigned URL...`
            );
            // Wait before retrying to get a fresh URL
            await new Promise((resolve) => setTimeout(resolve, 1000));
            continue; // Retry with fresh URL
          } else {
            // Parse S3 error response if available
            let s3Error = "";
            try {
              if (response.data) {
                const xmlText = Buffer.from(response.data).toString("utf-8");
                if (xmlText.includes("<Error>")) {
                  const codeMatch = xmlText.match(/<Code>(.*?)<\/Code>/);
                  const messageMatch = xmlText.match(/<Message>(.*?)<\/Message>/);
                  if (codeMatch) s3Error = ` (S3 Code: ${codeMatch[1]})`;
                  if (messageMatch) s3Error += ` - ${messageMatch[1]}`;
                }
              }
            } catch (e) {
              // Ignore parsing errors
            }
            throw new Error(
              `HTTP 403 Forbidden from S3${s3Error}. Presigned URL may be invalid, expired, or file may not exist.`
            );
          }
        }

        // Success - return the buffer
        return Buffer.from(response.data);
      } catch (error: any) {
        lastError = error;
        
        // Check for authentication errors first
        if (error.response?.status === 401) {
          throw new Error(
            "Authentication failed. Please refresh your access token and try again."
          );
        }

        // If it's a 403 and we haven't exhausted retries, continue to retry
        if (
          (error.response?.status === 403 || error.status === 403) &&
          attempt < maxRetries
        ) {
          console.error(
            `⚠️ [STORAGE API] S3 403 error (attempt ${attempt + 1}/${maxRetries + 1}), retrying with fresh URL...`
          );
          await new Promise((resolve) => setTimeout(resolve, 1000));
          continue; // Retry
        }

        // Extract detailed error information
        let errorMessage = "Unknown error";
        if (error.response) {
          const status = error.response.status;
          const statusText = error.response.statusText;
          const data = error.response.data;
          errorMessage = `HTTP ${status} ${statusText}`;
          
          // Try to parse S3 XML error response
          if (status === 403 && data) {
            try {
              const xmlText = Buffer.from(data).toString("utf-8");
              if (xmlText.includes("<Error>")) {
                const codeMatch = xmlText.match(/<Code>(.*?)<\/Code>/);
                const messageMatch = xmlText.match(/<Message>(.*?)<\/Message>/);
                if (codeMatch) {
                  errorMessage += ` (S3 Error Code: ${codeMatch[1]})`;
                }
                if (messageMatch) {
                  errorMessage += ` - ${messageMatch[1]}`;
                }
              }
            } catch (e) {
              // Ignore XML parsing errors
            }
          } else if (data?.message) {
            errorMessage += `: ${data.message}`;
          }
        } else if (error.request) {
          errorMessage = "No response received from download endpoint";
          if (error.code === "ECONNREFUSED") {
            errorMessage = "Connection refused";
          } else if (error.code === "ETIMEDOUT") {
            errorMessage = "Request timeout";
          }
        } else {
          errorMessage = error.message || "Unknown error";
        }

        // If we've exhausted retries, throw the error
        if (attempt >= maxRetries) {
          throw new Error(`Failed to download file content: ${errorMessage}`);
        }
      }
    }

    // Should never reach here, but just in case
    throw lastError || new Error("Failed to download file content after retries");
  }

  /**
   * Get presigned URL for file download (for authenticated files)
   */
  async getPresignedDownloadUrl(fileId: string): Promise<string> {
    try {
      const response = await this.client.get(
        `/storage/api/v1/files/presigned-url/${fileId}`
      );
      return response.data.data.downloadUrl;
    } catch (error: any) {
      console.error("Error getting presigned URL:", error.message);
      throw new Error(`Failed to get presigned URL: ${error.message}`);
    }
  }

  /**
   * Get presigned URL for public file download (no auth required)
   */
  async getPublicPresignedDownloadUrl(fileId: string): Promise<string> {
    try {
      console.error(
        "🔗 [PUBLIC URL] Requesting public presigned URL for file:",
        fileId
      );

      // Use public endpoint that doesn't require authentication
      // Create a new axios instance without auth headers for public endpoint
      const publicClient = axios.create({
        baseURL: this.baseUrl,
        timeout: 30000,
      });

      const response = await publicClient.get(
        `/storage/api/v1/files/download/public/${fileId}`
      );

      console.error("🔗 [PUBLIC URL] Full response:", {
        status: response.status,
        code: response.data?.code,
        message: response.data?.message,
        hasData: !!response.data?.data,
        hasDownloadUrl: !!response.data?.data?.downloadUrl,
        downloadUrlFull: response.data?.data?.downloadUrl, // Log full URL for debugging
        downloadUrlPreview: response.data?.data?.downloadUrl?.substring(0, 150),
      });

      const downloadUrl = response.data?.data?.downloadUrl;

      if (!downloadUrl) {
        console.error("❌ [PUBLIC URL] No downloadUrl in response!");
        throw new Error("No downloadUrl in response from storage API");
      }

      // CRITICAL: Check if it's an S3 presigned URL
      const isS3Url =
        downloadUrl.includes("amazonaws.com") ||
        downloadUrl.includes("s3.") ||
        downloadUrl.includes(".s3.");

      console.error("🔍 [PUBLIC URL] URL Analysis:", {
        isS3Url,
        urlLength: downloadUrl.length,
        urlStart: downloadUrl.substring(0, 100),
        hasAmazonaws: downloadUrl.includes("amazonaws"),
        hasS3Dot: downloadUrl.includes("s3."),
        hasDotS3: downloadUrl.includes(".s3"),
        protocol: downloadUrl.split("://")[0],
        domain: downloadUrl.split("/")[2],
      });

      if (isS3Url) {
        console.error(
          "✅ [PUBLIC URL] Got S3 presigned URL (direct access, no auth needed):",
          downloadUrl.substring(0, 150) + "..."
        );
        return downloadUrl;
      }

      // If we got here, the storage API didn't return an S3 URL
      console.error(
        "❌ [PUBLIC URL] Storage API returned non-S3 URL:",
        downloadUrl
      );
      console.error(
        "⚠️ [PUBLIC URL] This URL may require authentication and will NOT work as a public download link!"
      );

      // The downloadUrl should ALWAYS be an S3 presigned URL
      // If not, something is wrong with the storage API
      throw new Error(
        `Storage API returned non-S3 URL: "${downloadUrl.substring(
          0,
          200
        )}". Expected S3 presigned URL. Check S3 configuration in storage API.`
      );
    } catch (error: any) {
      console.error("❌ [PUBLIC URL] Error getting public presigned URL:", {
        message: error.message,
        status: error.response?.status,
        statusText: error.response?.statusText,
        data: error.response?.data,
        url: `/storage/api/v1/files/download/public/${fileId}`,
      });

      // Check for authentication errors first
      if (error.response?.status === 401) {
        throw new Error(
          "Authentication failed. Please refresh your access token and try again."
        );
      }

      // DO NOT fallback to endpoint URLs - they require auth
      // Throw the error so the caller knows something is wrong
      throw new Error(
        `Failed to get public S3 presigned URL: ${error.message}. The file may not be marked as public or the S3 service is unavailable.`
      );
    }
  }

  /**
   * Extract text content from uploaded file
   */
  async extractFileContent(fileId: string): Promise<FileContent> {
    try {
      // First get file metadata
      const metadata = await this.getFileMetadata(fileId);

      if (metadata.code !== 200) {
        throw new Error("File not found or access denied");
      }

      const fileData = metadata.data;

      // Download file content
      const fileBuffer = await this.downloadFileContent(fileId);

      // Extract text based on file type using unified service
      const content = await fileProcessingService.extractTextFromBuffer(
        fileBuffer,
        fileData.mimeType
      );

      return {
        fileId,
        fileName: fileData.fileName,
        content,
        mimeType: fileData.mimeType,
        fileSize: fileData.fileSize,
      };
    } catch (error: any) {
      console.error("Error extracting file content:", error.message);
      throw new Error(`Failed to extract file content: ${error.message}`);
    }
  }

  /**
   * Process file for question generation with optimized chunking
   */
  async processFileForQuestionGeneration(fileId: string): Promise<{
    content: string;
    chunks: DocumentChunk[];
    metadata: any;
  }> {
    try {
      // Extract file content
      const fileContent = await this.extractFileContent(fileId);

      // Create optimized chunks for question generation using unified service
      const chunks = fileProcessingService.chunkTextContent(
        fileContent.content,
        2000,
        300
      );

      return {
        content: fileContent.content,
        chunks,
        metadata: {
          fileName: fileContent.fileName,
          fileSize: fileContent.fileSize,
          mimeType: fileContent.mimeType,
          totalChunks: chunks.length,
          totalWords: fileContent.content.split(/\s+/).length,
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
    return fileProcessingService.validateFileType(mimeType);
  }
}

// Export singleton instance
export const storageApiService = new StorageApiService();
