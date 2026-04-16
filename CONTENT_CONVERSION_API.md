# Content Conversion API - Frontend Integration Guide

## Overview

The Content Conversion API allows you to convert educational documents into three different formats:

1. **Presentations/PDFs** - Generate student-friendly presentations or PDF study materials
2. **Learning Sessions** - Create structured, topic-wise learning sessions with activities and assessments
3. **Video Scripts** - Generate educational video scripts with scene-by-scene breakdowns

**NEW:** All conversion types now support downloadable links in PDF or PPTX format!

## Base URL

```
Production: https://your-api-domain.com/ai/api/v1/content-conversion
Development: http://localhost:3005/ai/api/v1/content-conversion
```

**Important:** The base path includes `/ai` prefix. The full path structure is:

- Service base: `/ai`
- API base: `/api`
- Version: `/v1`
- Route: `/content-conversion`
- Endpoint: `/convert`

**Full endpoint:** `/ai/api/v1/content-conversion/convert`

## Authentication

Include the authorization token in the request headers:

```javascript
headers: {
  'Authorization': 'Bearer YOUR_TOKEN_HERE',
  'Content-Type': 'application/json'
}
```

---

## API Endpoint

### Convert Content

**Endpoint:** `POST /convert`

Converts a document based on the specified conversion type.

#### Request Body

```typescript
{
  fileId: string;                    // Required: File ID from storage API
  conversionType: string;            // Required: One of the three types below
  customPrompt?: string;             // Optional: Custom user instructions (e.g., "generate 10 sessions", "create downloadable link")
  options?: {                        // Optional: Conversion options
    outputFormat?: "presentation" | "pdf";  // Generate downloadable file (works with all conversion types!)
    style?: "academic" | "business" | "creative" | "minimal";
    includeImages?: boolean;
    slideCount?: number;
  };
  downloadOnly?: boolean;            // Optional: Set to true to only generate download link from cached content
}
```

#### Conversion Types

1. **`generatePresentationOrPDF`** - Generate presentations or PDFs
2. **`generateSessions`** - Generate structured learning sessions
3. **`generateVideoScript`** - Generate video scripts

---

## 🆕 Downloadable Links Feature

### Overview

You can now generate downloadable PDF or PPTX files for any conversion type. The API supports two formats:

- **PDF** - Universal format, compatible with all devices
- **PPTX** - PowerPoint format, editable presentations

### How It Works

1. **First Request**: Generate content (JSON structure returned)
2. **Second Request**: Request downloadable file using `options.outputFormat`
3. **Result**: Get a public S3 download link (valid for 1 hour)

### Requesting Downloadable Files

There are **three ways** to request a downloadable file:

#### Method 1: Using `options.outputFormat` (Recommended)

```javascript
// Generate content AND download link in one request
const response = await fetch("/ai/api/v1/content-conversion/convert", {
  method: "POST",
  headers: {
    Authorization: "Bearer YOUR_TOKEN",
    "Content-Type": "application/json",
  },
  body: JSON.stringify({
    fileId: "file-123-456",
    conversionType: "generateSessions",
    options: {
      outputFormat: "presentation", // or "pdf"
    },
  }),
});

const data = await response.json();
console.log(data.data.downloadLink); // S3 presigned URL
```

#### Method 2: Using Custom Prompt

```javascript
// Use natural language in customPrompt
const response = await fetch("/ai/api/v1/content-conversion/convert", {
  method: "POST",
  headers: {
    Authorization: "Bearer YOUR_TOKEN",
    "Content-Type": "application/json",
  },
  body: JSON.stringify({
    fileId: "file-123-456",
    conversionType: "generateSessions",
    customPrompt: "export as pptx", // Keywords: "export", "ppt", "pptx", "pdf", "download link"
  }),
});
```

#### Method 3: From Cached Content (Download Only)

If content was already generated, request a download link without regenerating:

```javascript
// Get download link from previously generated content
const response = await fetch("/ai/api/v1/content-conversion/convert", {
  method: "POST",
  headers: {
    Authorization: "Bearer YOUR_TOKEN",
    "Content-Type": "application/json",
  },
  body: JSON.stringify({
    fileId: "file-123-456",
    conversionType: "generateSessions",
    downloadOnly: true, // Don't regenerate, just create download link
    options: {
      outputFormat: "presentation", // or "pdf"
    },
  }),
});
```

### Download Link Response

When a download link is generated, the response includes:

```json
{
  "success": true,
  "data": {
    "fileId": "file-123-456",
    "conversionType": "generateSessions",
    "result": {
      /* ... generated content ... */
    },
    "downloadLink": "https://cognify-dev-bucket-s3.s3.ap-southeast-1.amazonaws.com/...",
    "generatedFileId": "691234567890abcdef123456",
    "createdAt": "2024-01-15T10:30:00.000Z"
  }
}
```

**Important Notes:**

- Download links are **public** and don't require authentication
- Links are valid for **1 hour** (3600 seconds)
- The file is stored permanently in S3 and can be downloaded anytime using the `generatedFileId`

---

## Conversion Type 1: Generate Presentation or PDF

### Basic Request (JSON only)

```javascript
const response = await fetch("/ai/api/v1/content-conversion/convert", {
  method: "POST",
  headers: {
    Authorization: "Bearer YOUR_TOKEN",
    "Content-Type": "application/json",
  },
  body: JSON.stringify({
    fileId: "file-123-456",
    conversionType: "generatePresentationOrPDF",
    customPrompt: "generate 15 slides with detailed explanations",
    options: {
      style: "academic",
      slideCount: 15,
    },
  }),
});

const data = await response.json();
// Returns JSON structure with slides
```

### Request with Downloadable PPTX

```javascript
const response = await fetch("/ai/api/v1/content-conversion/convert", {
  method: "POST",
  headers: {
    Authorization: "Bearer YOUR_TOKEN",
    "Content-Type": "application/json",
  },
  body: JSON.stringify({
    fileId: "file-123-456",
    conversionType: "generatePresentationOrPDF",
    customPrompt: "generate 15 slides",
    options: {
      outputFormat: "presentation", // Generate PPTX file
      style: "academic",
      slideCount: 15,
    },
  }),
});

const data = await response.json();
// Returns JSON + downloadLink for PPTX file
```

### Response Structure

```json
{
  "success": true,
  "data": {
    "fileId": "file-123-456",
    "conversionType": "generatePresentationOrPDF",
    "result": {
      "format": "presentation",
      "title": "Introduction to Physics",
      "slides": [
        {
          "chapter": "Chapter 1: Motion",
          "slideTitle": "Understanding Motion",
          "content": [
            "Motion is the change in position of an object over time",
            "Speed = Distance / Time",
            "Example: A car traveling 60 km in 1 hour has a speed of 60 km/h"
          ],
          "visualSuggestion": "Animated diagram showing moving objects"
        }
      ],
      "summary": {
        "totalSlides": 15,
        "estimatedDuration": "20 minutes"
      }
    },
    "downloadLink": "https://cognify-dev-bucket-s3.s3.ap-southeast-1.amazonaws.com/...",
    "generatedFileId": "691234567890abcdef123456",
    "createdAt": "2024-01-15T10:30:00.000Z"
  }
}
```

### Frontend Integration Example

```javascript
// React/Next.js Example
async function generatePresentation(fileId, options = {}) {
  try {
    const response = await fetch("/ai/api/v1/content-conversion/convert", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${getAuthToken()}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        fileId,
        conversionType: "generatePresentationOrPDF",
        customPrompt: options.customPrompt,
        options: {
          outputFormat: options.downloadFormat, // "presentation" or "pdf"
          style: options.style || "academic",
          slideCount: options.slideCount || 10,
        },
      }),
    });

    if (!response.ok) {
      const error = await response.json();
      throw new Error(error.error || "Conversion failed");
    }

    const result = await response.json();

    // If downloadLink is present, you can provide it to users
    if (result.data.downloadLink) {
      console.log("Download your file:", result.data.downloadLink);
      // Or automatically trigger download
      window.location.href = result.data.downloadLink;
    }

    return result.data.result; // Contains slides array
  } catch (error) {
    console.error("Error generating presentation:", error);
    throw error;
  }
}

// Usage: Generate JSON only
const slides = await generatePresentation("file-123", {
  style: "academic",
  slideCount: 15,
});

// Usage: Generate with PPTX download link
const slidesWithDownload = await generatePresentation("file-123", {
  downloadFormat: "presentation",
  style: "academic",
  slideCount: 15,
});
```

---

## Conversion Type 2: Generate Sessions

### Basic Request (JSON only)

```javascript
const response = await fetch("/ai/api/v1/content-conversion/convert", {
  method: "POST",
  headers: {
    Authorization: "Bearer YOUR_TOKEN",
    "Content-Type": "application/json",
  },
  body: JSON.stringify({
    fileId: "file-123-456",
    conversionType: "generateSessions",
    customPrompt: "generate 10 sessions with practice activities",
  }),
});

const data = await response.json();
// Returns JSON structure with chapters and sessions
```

### Request with Downloadable PDF

```javascript
const response = await fetch("/ai/api/v1/content-conversion/convert", {
  method: "POST",
  headers: {
    Authorization: "Bearer YOUR_TOKEN",
    "Content-Type": "application/json",
  },
  body: JSON.stringify({
    fileId: "file-123-456",
    conversionType: "generateSessions",
    customPrompt: "generate 10 sessions",
    options: {
      outputFormat: "pdf", // Generate PDF file
    },
  }),
});

const data = await response.json();
// Returns JSON + downloadLink for PDF file
```

### Request with Downloadable PPTX

```javascript
const response = await fetch("/ai/api/v1/content-conversion/convert", {
  method: "POST",
  headers: {
    Authorization: "Bearer YOUR_TOKEN",
    "Content-Type": "application/json",
  },
  body: JSON.stringify({
    fileId: "file-123-456",
    conversionType: "generateSessions",
    customPrompt: "generate 10 sessions",
    options: {
      outputFormat: "presentation", // Generate PPTX file
    },
  }),
});

const data = await response.json();
// Returns JSON + downloadLink for PPTX file
```

### Response Structure

```json
{
  "success": true,
  "data": {
    "fileId": "file-123-456",
    "conversionType": "generateSessions",
    "result": {
      "totalChapters": 3,
      "chapters": [
        {
          "chapterTitle": "Introduction to Physics",
          "chapterSummary": "This chapter covers the basics of physics including motion, force, and energy.",
          "sessions": [
            {
              "title": "Understanding Motion",
              "duration": "45 minutes",
              "learningObjectives": [
                "Define motion and its types",
                "Calculate speed and velocity",
                "Apply motion equations to solve problems"
              ],
              "topicsCovered": [
                "Types of motion",
                "Speed and velocity",
                "Acceleration"
              ],
              "activities": [
                {
                  "type": "Lecture",
                  "description": "Teacher explains concepts with examples and diagrams"
                },
                {
                  "type": "Practice",
                  "description": "Students solve problems in groups"
                }
              ],
              "assessment": {
                "type": "Quiz",
                "description": "10 multiple-choice questions on motion concepts"
              },
              "keyTakeaways": [
                "Motion is relative to a reference point",
                "Speed is a scalar quantity, velocity is a vector"
              ]
            }
          ]
        }
      ],
      "recommendations": {
        "totalSessionsSuggested": 12,
        "estimatedTotalDuration": "9 hours",
        "topicsNeedingMorePractice": ["Vector addition", "Projectile motion"]
      }
    },
    "downloadLink": "https://cognify-dev-bucket-s3.s3.ap-southeast-1.amazonaws.com/...",
    "generatedFileId": "691234567890abcdef123456",
    "createdAt": "2024-01-15T10:30:00.000Z"
  }
}
```

### Frontend Integration Example

```javascript
// React/Next.js Example
async function generateSessions(fileId, options = {}) {
  try {
    const response = await fetch("/ai/api/v1/content-conversion/convert", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${getAuthToken()}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        fileId,
        conversionType: "generateSessions",
        customPrompt: options.customPrompt,
        options: options.downloadFormat
          ? { outputFormat: options.downloadFormat }
          : undefined,
      }),
    });

    if (!response.ok) {
      const error = await response.json();
      throw new Error(error.error || "Session generation failed");
    }

    const result = await response.json();

    // If downloadLink is present
    if (result.data.downloadLink) {
      console.log("Download your sessions:", result.data.downloadLink);
    }

    return result.data.result; // Contains chapters and sessions
  } catch (error) {
    console.error("Error generating sessions:", error);
    throw error;
  }
}

// Usage: Generate JSON only
const sessions = await generateSessions("file-123", {
  customPrompt: "generate 10 sessions",
});

// Usage: Generate with PDF download link
const sessionsWithPDF = await generateSessions("file-123", {
  customPrompt: "generate 10 sessions",
  downloadFormat: "pdf",
});

// Usage: Generate with PPTX download link
const sessionsWithPPTX = await generateSessions("file-123", {
  customPrompt: "generate 10 sessions",
  downloadFormat: "presentation",
});
```

---

## Conversion Type 3: Generate Video Script

### Basic Request (JSON only)

```javascript
const response = await fetch("/ai/api/v1/content-conversion/convert", {
  method: "POST",
  headers: {
    Authorization: "Bearer YOUR_TOKEN",
    "Content-Type": "application/json",
  },
  body: JSON.stringify({
    fileId: "file-123-456",
    conversionType: "generateVideoScript",
    customPrompt: "create engaging video script with animations",
  }),
});

const data = await response.json();
// Returns JSON structure with video chapters and scenes
```

### Request with Downloadable PDF

```javascript
const response = await fetch("/ai/api/v1/content-conversion/convert", {
  method: "POST",
  headers: {
    Authorization: "Bearer YOUR_TOKEN",
    "Content-Type": "application/json",
  },
  body: JSON.stringify({
    fileId: "file-123-456",
    conversionType: "generateVideoScript",
    customPrompt: "create engaging video script",
    options: {
      outputFormat: "pdf", // Generate PDF file
    },
  }),
});

const data = await response.json();
// Returns JSON + downloadLink for PDF file
```

### Request with Downloadable PPTX

```javascript
const response = await fetch("/ai/api/v1/content-conversion/convert", {
  method: "POST",
  headers: {
    Authorization: "Bearer YOUR_TOKEN",
    "Content-Type": "application/json",
  },
  body: JSON.stringify({
    fileId: "file-123-456",
    conversionType: "generateVideoScript",
    customPrompt: "create engaging video script",
    options: {
      outputFormat: "presentation", // Generate PPTX file
    },
  }),
});

const data = await response.json();
// Returns JSON + downloadLink for PPTX file
```

### Response Structure

```json
{
  "success": true,
  "data": {
    "fileId": "file-123-456",
    "conversionType": "generateVideoScript",
    "result": {
      "title": "Introduction to Physics",
      "videoChapters": [
        {
          "chapterTitle": "Understanding Motion",
          "summary": "This video explains the concept of motion and its various types.",
          "scenes": [
            {
              "sceneTitle": "Scene 1: Introduction to Motion",
              "duration": "1m 30s",
              "voiceOverScript": "Welcome students! In this video, we'll explore the concept of motion. Motion is all around us - from the cars on the road to the planets in space. Let's understand what motion really means.",
              "visualSuggestions": [
                "Animated diagram of moving objects",
                "Simple timeline showing speed changes",
                "Real-world examples: car, ball, bird"
              ],
              "onScreenText": [
                "Definition of Motion",
                "Key Formula: Speed = Distance / Time"
              ],
              "backgroundMusic": "soft-inspirational",
              "tone": "friendly and clear"
            }
          ]
        }
      ],
      "summary": {
        "totalVideoDuration": "15 minutes",
        "recommendedVideoStyle": "Animated Explainer",
        "targetAudience": "Grade 9 students"
      }
    },
    "downloadLink": "https://cognify-dev-bucket-s3.s3.ap-southeast-1.amazonaws.com/...",
    "generatedFileId": "691234567890abcdef123456",
    "createdAt": "2024-01-15T10:30:00.000Z"
  }
}
```

### Frontend Integration Example

```javascript
// React/Next.js Example
async function generateVideoScript(fileId, options = {}) {
  try {
    const response = await fetch("/ai/api/v1/content-conversion/convert", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${getAuthToken()}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        fileId,
        conversionType: "generateVideoScript",
        customPrompt: options.customPrompt,
        options: options.downloadFormat
          ? { outputFormat: options.downloadFormat }
          : undefined,
      }),
    });

    if (!response.ok) {
      const error = await response.json();
      throw new Error(error.error || "Video script generation failed");
    }

    const result = await response.json();

    // If downloadLink is present
    if (result.data.downloadLink) {
      console.log("Download your video script:", result.data.downloadLink);
    }

    return result.data.result; // Contains videoChapters and scenes
  } catch (error) {
    console.error("Error generating video script:", error);
    throw error;
  }
}

// Usage: Generate JSON only
const script = await generateVideoScript("file-123", {
  customPrompt: "create engaging script",
});

// Usage: Generate with PDF download link
const scriptWithPDF = await generateVideoScript("file-123", {
  customPrompt: "create engaging script",
  downloadFormat: "pdf",
});

// Usage: Generate with PPTX download link
const scriptWithPPTX = await generateVideoScript("file-123", {
  customPrompt: "create engaging script",
  downloadFormat: "presentation",
});
```

---

## Complete React Component Example

```jsx
import React, { useState } from "react";

const ContentConverter = () => {
  const [fileId, setFileId] = useState("");
  const [conversionType, setConversionType] = useState(
    "generatePresentationOrPDF"
  );
  const [customPrompt, setCustomPrompt] = useState("");
  const [downloadFormat, setDownloadFormat] = useState(""); // "", "pdf", or "presentation"
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState(null);
  const [error, setError] = useState(null);
  const [options, setOptions] = useState({
    style: "academic",
    slideCount: 10,
  });

  const handleConvert = async () => {
    if (!fileId) {
      setError("Please provide a file ID");
      return;
    }

    setLoading(true);
    setError(null);
    setResult(null);

    try {
      const requestBody = {
        fileId,
        conversionType,
        customPrompt: customPrompt || undefined,
      };

      // Add options based on conversion type and download format
      if (conversionType === "generatePresentationOrPDF") {
        requestBody.options = {
          ...options,
          ...(downloadFormat && { outputFormat: downloadFormat }),
        };
      } else if (downloadFormat) {
        requestBody.options = {
          outputFormat: downloadFormat,
        };
      }

      const response = await fetch("/ai/api/v1/content-conversion/convert", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${localStorage.getItem("token")}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(requestBody),
      });

      if (!response.ok) {
        const errorData = await response.json();
        throw new Error(errorData.error || "Conversion failed");
      }

      const data = await response.json();
      setResult(data.data);

      // If download link is present, you can auto-download or show it to the user
      if (data.data.downloadLink) {
        console.log("Download link generated:", data.data.downloadLink);
        // Optional: Auto-download
        // window.location.href = data.data.downloadLink;
      }
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="content-converter">
      <h2>Content Converter</h2>

      <div className="form-group">
        <label>File ID:</label>
        <input
          type="text"
          value={fileId}
          onChange={(e) => setFileId(e.target.value)}
          placeholder="Enter file ID"
        />
      </div>

      <div className="form-group">
        <label>Conversion Type:</label>
        <select
          value={conversionType}
          onChange={(e) => setConversionType(e.target.value)}
        >
          <option value="generatePresentationOrPDF">Presentation/PDF</option>
          <option value="generateSessions">Learning Sessions</option>
          <option value="generateVideoScript">Video Script</option>
        </select>
      </div>

      <div className="form-group">
        <label>Custom Instructions (Optional):</label>
        <textarea
          value={customPrompt}
          onChange={(e) => setCustomPrompt(e.target.value)}
          placeholder="e.g., 'generate 10 sessions', 'create engaging content'"
          rows={3}
        />
      </div>

      <div className="form-group">
        <label>Download Format (Optional):</label>
        <select
          value={downloadFormat}
          onChange={(e) => setDownloadFormat(e.target.value)}
        >
          <option value="">JSON only (no download)</option>
          <option value="pdf">PDF</option>
          <option value="presentation">PowerPoint (PPTX)</option>
        </select>
        <small>
          Select a format to generate a downloadable file along with JSON data
        </small>
      </div>

      {conversionType === "generatePresentationOrPDF" && (
        <div className="options-group">
          <label>Style:</label>
          <select
            value={options.style}
            onChange={(e) => setOptions({ ...options, style: e.target.value })}
          >
            <option value="academic">Academic</option>
            <option value="business">Business</option>
            <option value="creative">Creative</option>
            <option value="minimal">Minimal</option>
          </select>

          <label>Slide Count:</label>
          <input
            type="number"
            value={options.slideCount}
            onChange={(e) =>
              setOptions({ ...options, slideCount: parseInt(e.target.value) })
            }
            min="1"
            max="50"
          />
        </div>
      )}

      <button onClick={handleConvert} disabled={loading}>
        {loading ? "Converting..." : "Convert Content"}
      </button>

      {error && <div className="error">{error}</div>}

      {result && (
        <div className="result">
          <h3>Conversion Result</h3>

          {result.downloadLink && (
            <div className="download-section">
              <h4>Download File</h4>
              <a
                href={result.downloadLink}
                target="_blank"
                rel="noopener noreferrer"
              >
                <button>
                  Download {downloadFormat === "pdf" ? "PDF" : "PowerPoint"}
                </button>
              </a>
              <p>
                <small>Link expires in 1 hour</small>
              </p>
            </div>
          )}

          <h4>Generated Content (JSON)</h4>
          <pre>{JSON.stringify(result.result, null, 2)}</pre>
        </div>
      )}
    </div>
  );
};

export default ContentConverter;
```

---

## Two-Step Workflow: Generate Then Download

For better user experience, you can split content generation and download into two steps:

### Step 1: Generate Content (First Request)

```javascript
// Generate content without download link
const response1 = await fetch("/ai/api/v1/content-conversion/convert", {
  method: "POST",
  headers: {
    Authorization: "Bearer YOUR_TOKEN",
    "Content-Type": "application/json",
  },
  body: JSON.stringify({
    fileId: "file-123-456",
    conversionType: "generateSessions",
    customPrompt: "generate 10 sessions",
  }),
});

const data1 = await response1.json();
// Display JSON content to user
```

### Step 2: Request Download Link (Second Request)

```javascript
// Later, when user clicks "Export as PDF" or "Export as PPTX"
const response2 = await fetch("/ai/api/v1/content-conversion/convert", {
  method: "POST",
  headers: {
    Authorization: "Bearer YOUR_TOKEN",
    "Content-Type": "application/json",
  },
  body: JSON.stringify({
    fileId: "file-123-456",
    conversionType: "generateSessions",
    downloadOnly: true, // Don't regenerate, use cached content
    options: {
      outputFormat: userSelectedFormat, // "pdf" or "presentation"
    },
  }),
});

const data2 = await response2.json();
window.location.href = data2.data.downloadLink; // Auto-download
```

### React Component for Two-Step Workflow

```jsx
const TwoStepConverter = () => {
  const [fileId, setFileId] = useState("");
  const [generatedContent, setGeneratedContent] = useState(null);
  const [loading, setLoading] = useState(false);

  // Step 1: Generate content
  const generateContent = async () => {
    setLoading(true);
    try {
      const response = await fetch("/ai/api/v1/content-conversion/convert", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${getToken()}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          fileId,
          conversionType: "generateSessions",
        }),
      });
      const data = await response.json();
      setGeneratedContent(data.data);
    } catch (error) {
      console.error(error);
    } finally {
      setLoading(false);
    }
  };

  // Step 2: Export as file
  const exportAsFile = async (format) => {
    setLoading(true);
    try {
      const response = await fetch("/ai/api/v1/content-conversion/convert", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${getToken()}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          fileId,
          conversionType: "generateSessions",
          downloadOnly: true,
          options: {
            outputFormat: format, // "pdf" or "presentation"
          },
        }),
      });
      const data = await response.json();

      // Auto-download
      window.location.href = data.data.downloadLink;
    } catch (error) {
      console.error(error);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div>
      <input
        value={fileId}
        onChange={(e) => setFileId(e.target.value)}
        placeholder="File ID"
      />
      <button onClick={generateContent} disabled={loading}>
        Generate Sessions
      </button>

      {generatedContent && (
        <div>
          <h3>Generated Content</h3>
          <pre>{JSON.stringify(generatedContent.result, null, 2)}</pre>

          <div style={{ marginTop: "20px" }}>
            <button onClick={() => exportAsFile("pdf")} disabled={loading}>
              Export as PDF
            </button>
            <button
              onClick={() => exportAsFile("presentation")}
              disabled={loading}
            >
              Export as PPTX
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
```

---

## Error Handling

### Error Response Format

```json
{
  "error": "An error occurred while converting the content. Please try again."
}
```

### Common Error Scenarios

1. **Missing fileId**

   ```json
   {
     "error": "fileId is required"
   }
   ```

2. **Invalid conversionType**

   ```json
   {
     "error": "conversionType must be one of: generatePresentationOrPDF, generateSessions, generateVideoScript"
   }
   ```

3. **No cached content for download-only request**

   ```json
   {
     "error": "An error occurred while converting the content. Please try again."
   }
   ```

   _This happens when you set `downloadOnly: true` but haven't generated content yet._

4. **File not found**
   ```json
   {
     "error": "An error occurred while converting the content. Please try again."
   }
   ```

### Error Handling Example

```javascript
try {
  const response = await fetch("/ai/api/v1/content-conversion/convert", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(requestBody),
  });

  if (!response.ok) {
    const errorData = await response.json();

    if (response.status === 400) {
      // Validation error
      console.error("Validation error:", errorData.error);
    } else if (response.status === 500) {
      // Server error
      console.error("Server error:", errorData.error);
    }

    throw new Error(errorData.error);
  }

  const data = await response.json();
  return data.data;
} catch (error) {
  // Handle network errors, parsing errors, etc.
  console.error("Conversion failed:", error);
  throw error;
}
```

---

## TypeScript Types

```typescript
// Content Conversion Types
export type ContentConversionType =
  | "generatePresentationOrPDF"
  | "generateSessions"
  | "generateVideoScript";

export interface ConvertContentRequest {
  fileId: string;
  conversionType: ContentConversionType;
  customPrompt?: string;
  downloadOnly?: boolean; // Set to true to only generate download link
  options?: {
    outputFormat?: "presentation" | "pdf"; // Works with all conversion types!
    style?: "academic" | "business" | "creative" | "minimal";
    includeImages?: boolean;
    slideCount?: number;
  };
}

export interface ConversionResponse {
  success: boolean;
  data: {
    fileId: string;
    conversionType: ContentConversionType;
    result: any; // Type depends on conversionType
    downloadLink?: string; // S3 presigned URL (if outputFormat was specified)
    generatedFileId?: string; // Storage file ID (if downloadLink was generated)
    createdAt: string;
  };
}

// Presentation/PDF Result Types
export interface PresentationResult {
  format: "presentation" | "pdf";
  title: string;
  slides: Array<{
    chapter: string;
    slideTitle: string;
    content: string[];
    visualSuggestion: string;
  }>;
  summary: {
    totalSlides: number;
    estimatedDuration: string;
  };
}

// Sessions Result Types
export interface SessionsResult {
  totalChapters: number;
  chapters: Array<{
    chapterTitle: string;
    chapterSummary: string;
    sessions: Array<{
      title: string;
      duration: string;
      learningObjectives: string[];
      topicsCovered: string[];
      activities: Array<{
        type: string;
        description: string;
      }>;
      assessment: {
        type: string;
        description: string;
      };
      keyTakeaways: string[];
    }>;
  }>;
  recommendations: {
    totalSessionsSuggested: number;
    estimatedTotalDuration: string;
    topicsNeedingMorePractice: string[];
  };
}

// Video Script Result Types
export interface VideoScriptResult {
  title: string;
  videoChapters: Array<{
    chapterTitle: string;
    summary: string;
    scenes: Array<{
      sceneTitle: string;
      duration: string;
      voiceOverScript: string;
      visualSuggestions: string[];
      onScreenText: string[];
      backgroundMusic: string;
      tone: string;
    }>;
  }>;
  summary: {
    totalVideoDuration: string;
    recommendedVideoStyle: string;
    targetAudience: string;
  };
}
```

---

## Integration Checklist

- [ ] Set up authentication token handling
- [ ] Implement file upload to storage API (to get fileId)
- [ ] Create UI for selecting conversion type
- [ ] Add options UI for Presentation/PDF conversion
- [ ] **Add download format selector (PDF/PPTX)**
- [ ] Implement API call with proper error handling
- [ ] Display results in appropriate format
- [ ] **Implement download link handling and auto-download**
- [ ] Add loading states and progress indicators
- [ ] Handle edge cases (empty files, invalid formats, etc.)
- [ ] Add retry logic for failed requests
- [ ] Implement result caching if needed
- [ ] **Handle download link expiration (1 hour)**

---

## Best Practices

1. **Always validate fileId** before making the API call
2. **Show loading indicators** during conversion (can take 10-60 seconds)
3. **Handle errors gracefully** with user-friendly messages
4. **Cache JSON results** if the same file is converted multiple times
5. **Validate conversionType** on the frontend before sending
6. **Use TypeScript** for type safety
7. **Implement retry logic** for network failures
8. **Show progress** for long-running conversions
9. **🆕 Inform users about download link expiration** (1 hour validity)
10. **🆕 Allow users to regenerate expired links** using `downloadOnly: true`
11. **🆕 Consider two-step workflow** (generate → preview → export)
12. **🆕 Store `generatedFileId`** for permanent access to files

---

## Performance Tips

1. **Use `downloadOnly: true`** when requesting multiple formats from the same content
2. **Cache JSON responses** to avoid redundant API calls
3. **Show preview** before generating downloadable files
4. **Defer download generation** until user explicitly requests it
5. **Use webhooks** for very large files (future feature)

---

## Support

For issues or questions, contact the development team or refer to the main API documentation.

---

## Changelog

### v2.0.0 (Latest)

- ✨ Added downloadable file support (PDF/PPTX)
- ✨ Added `options.outputFormat` for all conversion types
- ✨ Added `downloadOnly` flag for cached content
- ✨ S3 presigned URLs for secure public downloads
- 📝 Updated all examples with download link integration

### v1.0.0

- Initial release with JSON-only responses
- Support for presentations, sessions, and video scripts
