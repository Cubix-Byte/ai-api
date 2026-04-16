# AI API - Smart Question Generation Documentation

## Overview

The AI API provides intelligent question generation from uploaded documents with advanced prompt parsing capabilities. It supports both simple and complex prompts with exact quantity control for each question type.

## Features

### ✅ **Advanced Prompt Parsing**

- **Simple Prompts**: `"Generate 5 MCQ questions"` → generates exactly 5 MCQs
- **Complex Prompts**: `"generate 5 mcq 3 truefalse 2 subjective"` → generates exactly 10 questions (5+3+2)
- **Exact Quantity Control**: Each question type generates the requested number

### ✅ **Supported Question Types**

- `mcq` - Multiple Choice Questions
- `trueFalse` - True/False Questions
- `subjective` - Subjective/Open-ended Questions
- `poll` - Poll Questions
- `fillInTheBlank` - Fill in the Blank Questions
- `shortAnswer` - Short Answer Questions
- `longAnswer` - Long Answer Questions
- `matching` - Matching Questions
- `brainstorming` - Brainstorming Questions

### ✅ **Media Support**

- **Image URLs**: Questions can include relevant images via `imageUrl` field
- **Video URLs**: Questions can include educational videos via `videoUrl` field
- **Automatic Inclusion**: Media URLs are included by default when relevant
- **Educational Focus**: Images and videos enhance learning experience

### ✅ **File Processing & Grounding**

- **PDF Support**: Full text extraction using `pdf-parse`
- **DOCX Support**: Full text extraction using `mammoth`
- **Intelligent Chunking**: Paragraph-based chunking for better context
- **Vector Storage**: OpenAI Vector Store via Responses API `file_search` tool (no Pinecone required)

## API Endpoints

### Base URL

```
http://localhost:3005/ai/api/v1
```

### Authentication

All endpoints require Bearer token authentication:

```
Authorization: Bearer <your_jwt_token>
```

### Available Endpoints

- **POST** `/questions/generate` - Generate questions using OpenAI Vector Store (recommended)
- **POST** `/questions/smart-generate` - Generate questions using Pinecone Vector Store (legacy/alternative)

## Question Generation

### POST `/questions/generate` (OpenAI Vector Store)

Generate questions from uploaded files using OpenAI Vector Store with `file_search` tool. Streaming response.

**Recommended**: Uses OpenAI Responses API with automatic file retrieval via `file_search`.

### POST `/questions/smart-generate` (Pinecone Vector Store)

Generate questions from uploaded files using Pinecone vector store. Streaming response.

**Legacy/Alternative**: Uses Pinecone for vector search and traditional context retrieval.

#### Request Body

```json
{
  "fileId": "string (required)",
  "questionType": ["string"] (required),
  "customPrompt": "string (optional)",
  "options": {
    "difficulty": "easy|medium|hard",
    "maxQuestions": number,
    "includeExplanations": boolean,
    "language": "string"
  }
}
```

#### Prompt Examples

**Simple Prompts:**

```json
{
  "customPrompt": "Generate 5 MCQ questions"
}
```

**Complex Prompts:**

```json
{
  "customPrompt": "generate 5 mcq 3 truefalse 2 subjective"
}
```

**Supported Complex Prompt Formats:**

- `"generate 5 mcq 3 truefalse 2 subjective"`
- `"generate 2 mcq 1 poll 3 fill blanks"`
- `"generate 3 mcq 2 short answer 1 long answer"`
- `"generate 4 mcq 2 matching 1 brainstorming"`

#### Response Format

Server-Sent Events (SSE) stream with the following event types:

**Metadata Events:**

```json
data: {"type":"metadata","data":{"sessionId":"...","message":"Extracting file content...","timestamp":"..."}}
data: {"type":"metadata","data":{"sessionId":"...","message":"Processing document embeddings...","timestamp":"..."}}
data: {"type":"metadata","data":{"sessionId":"...","message":"Generating questions...","timestamp":"..."}}
```

**Question Events:**

```json
data: {"type":"question","data":{"id":"q_123_0","type":"mcq","question":"What is...?","options":["A","B","C","D"],"answer":"A","explanation":"...","difficulty":"medium","context":"","imageUrl":"https://example.com/image.jpg","videoUrl":"https://example.com/video.mp4","metadata":{"confidence":0.8,"source":"openai"}}}
```

**Completion Event:**

```json
data: {"type":"complete","data":{"totalQuestions":5,"questionTypes":{"mcq":5,"trueFalse":0,"subjective":0},"difficulty":{"easy":0,"medium":5,"hard":0},"processingTime":1234,"fileInfo":{"fileName":"document.pdf","fileSize":12345,"mimeType":"application/pdf"}}}
```

**End Event:**

```json
data: {"type":"end","timestamp":"..."}
```

## Vector Store Management

Vector stores are managed automatically by the API using OpenAI Vector Stores; no manual endpoints are required.

## Health Check

### GET `/health`

Check if the AI API is running.

## Error Handling

The API returns appropriate HTTP status codes and error messages:

- `400` - Bad Request (invalid parameters)
- `401` - Unauthorized (missing/invalid token)
- `404` - Not Found (file not found)
- `500` - Internal Server Error

## Configuration

### Environment Variables

```env
# OpenAI Configuration
OPENAI_API_KEY=your_openai_api_key
OPENAI_MODEL=gpt-4o

# Vector Store Options:
# - OpenAI Vector Store (default, no extra config needed) - used by /questions/generate
# - Pinecone Configuration (optional, only for /questions/smart-generate)
PINECONE_API_KEY=your_pinecone_api_key
PINECONE_INDEX_NAME=your_pinecone_index_name
PINECONE_NAMESPACE=default

# Storage API Configuration
STORAGE_API_URL=http://localhost:3004
STORAGE_API_TOKEN=your_storage_api_token

# Server Configuration
PORT=3005
NODE_ENV=development
```

## Testing with Postman

1. **Import Collection**: Import the provided Postman collection or create a request
2. **Set Variables**: Update `baseUrl`, `token`, and `fileId`
3. **Authentication**: Set Bearer token in Postman
4. **Generate Questions**: Call `POST /ai/api/v1/questions/generate` with `fileId`

Example request body:

```
{
  "fileId": "{{fileId}}",
  "questionType": ["mcq","truefalse","shortanswer","longanswer","fillintheblank"],
  "customPrompt": "Generate 6 mcq 4 truefalse 3 short_answer total marks 50",
  "options": { "difficulty": "medium", "includeExplanations": true }
}
```

Note: Postman does not render SSE natively; use the Console to view streaming chunks or `curl -N`.

### Test Examples

**Simple Prompt Test:**

```json
{
  "fileId": "{{file_id}}",
  "questionType": ["mcq"],
  "customPrompt": "Generate 5 MCQ questions",
  "options": {
    "difficulty": "medium",
    "includeExplanations": true
  }
}
```

**Complex Prompt Test:**

```json
{
  "fileId": "{{file_id}}",
  "questionType": ["mcq", "trueFalse", "subjective"],
  "customPrompt": "generate 5 mcq 3 truefalse 2 subjective",
  "options": {
    "difficulty": "medium",
    "includeExplanations": true
  }
}
```

## Troubleshooting

### Common Issues

1. **Server Not Responding**: Ensure all services are running (AI API, Storage API, MongoDB)
2. **Authentication Errors**: Check JWT token validity
3. **File Not Found**: Verify file ID exists in Storage API
4. **Question Count Mismatch**: Ensure server is restarted after code changes

### Debug Steps

1. Check health endpoints
2. Verify authentication token
3. Test with simple prompts first
4. Check server logs for errors
5. Restart services if needed

## Version History

- **v3.0.0**: Switched to OpenAI Vector Store + `file_search` and removed Pinecone
- **v2.0.0**: Added complex prompt parsing with exact quantity control
- **v1.0.0**: Initial release with basic question generation

## Support

For issues or questions, check the server logs and ensure all dependencies are properly configured.
