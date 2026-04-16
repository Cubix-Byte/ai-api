# AI API - Smart Question Generation - Postman Collection Guide

## 📋 **Overview**

This Postman collection provides comprehensive testing for the AI-powered question generation system. It includes authentication, file management, question generation, and error testing scenarios.

## 🚀 **Quick Start**

### 1. **Import Collection**

- Import `postman_collection_smart_questions.json` into Postman
- Import `postman_environment_smart_questions.json` as environment

### 2. **Set Up Environment**

- Update `base_url` to your AI API URL (default: `http://localhost:3005`)
- Update `storage_base_url` to your Storage API URL (default: `http://localhost:3004`)

### 3. **Authentication Flow**

1. Run **Login** request to get authentication token
2. Token is automatically stored in `auth_token` variable
3. All subsequent requests use Bearer token authentication

## 📁 **Collection Structure**

### **1. Authentication**

- **Login**: Get authentication token
- **Register User**: Create new user account

### **2. File Management (Storage API)**

- **Upload File**: Upload PDF/DOCX for question generation
- **Get File Metadata**: Retrieve file information
- **Download File**: Download file content

### **3. AI Question Generation**

- **Generate Questions (Streaming)**: Main endpoint with full options
- **Generate MCQ Questions Only**: Multiple choice questions only
- **Generate Subjective Questions Only**: Open-ended questions only
- **Generate Mixed Question Types**: Multiple question types
- **All Question Types Demo**: Comprehensive demo of all available question types

### **4. Vector Store Management**

- **Get Vector Store Statistics**: View embedding statistics
- **Cleanup File Embeddings**: Remove file embeddings

### **5. Health Checks**

- **AI API Health Check**: Verify AI API status
- **Storage API Health Check**: Verify Storage API status

### **6. Error Testing**

- **Invalid File ID**: Test error handling
- **Missing Question Types**: Test validation
- **Invalid Question Types**: Test type validation
- **Rate Limit Test**: Test rate limiting

## 🎯 **Question Types Supported**

The AI API supports the following question types:

- **mcq**: Multiple Choice Questions (singular)
- **mcqs**: Multiple Choice Questions (plural)
- **subjective**: Open-ended questions requiring detailed answers
- **fillBlanks**: Fill-in-the-blank questions (camelCase)
- **fillInTheBlank**: Fill-in-the-blank questions (descriptive)
- **trueFalse**: True/False questions
- **shortAnswer**: Short answer questions requiring brief responses
- **longAnswer**: Long answer questions requiring comprehensive responses
- **open**: Open-ended questions encouraging critical thinking
- **poll**: Poll questions for audience engagement
- **matching**: Matching questions with pairs of related items
- **brainstorming**: Brainstorming questions encouraging creative thinking

## 🔧 **Environment Variables**

| Variable           | Description                    | Default Value           |
| ------------------ | ------------------------------ | ----------------------- |
| `base_url`         | AI API base URL                | `http://localhost:3005` |
| `storage_base_url` | Storage API base URL           | `http://localhost:3004` |
| `auth_token`       | JWT authentication token       | Auto-populated          |
| `file_id`          | Uploaded file ID               | Auto-populated          |
| `user_id`          | Current user ID                | Auto-populated          |
| `tenant_id`        | Current tenant ID              | Auto-populated          |
| `session_id`       | Question generation session ID | Auto-populated          |

## 📡 **API Endpoints**

### **Authentication Endpoints**

#### **POST** `/user/api/v1/auth/login`

```json
{
  "username": "superadmin",
  "password": "SuperAdmin123!"
}
```

#### **POST** `/user/api/v1/auth/register`

```json
{
  "username": "testuser",
  "email": "test@example.com",
  "password": "Test123!"
}
```

### **File Management Endpoints**

#### **POST** `/storage/api/v1/files/upload`

- **Content-Type**: `multipart/form-data`
- **Body**: File upload with metadata
- **Response**: File ID for question generation

#### **GET** `/storage/api/v1/files/{fileId}`

- **Response**: File metadata and information

### **AI Question Generation Endpoints**

#### **POST** `/ai/api/v1/questions/generate`

- **Content-Type**: `application/json`
- **Accept**: `text/event-stream`
- **Body**:

```json
{
  "fileId": "string",
  "questionType": ["MCQ", "SUBJECTIVE", "FILL_BLANKS", "TRUE_FALSE", "OPEN"],
  "customPrompt": "string (optional)",
  "options": {
    "difficulty": "easy|medium|hard",
    "maxQuestions": 5,
    "includeExplanations": true,
    "language": "en"
  }
}
```

#### **GET** `/ai/api/v1/questions/vectorstore/stats`

- **Response**: Vector store statistics

#### **DELETE** `/ai/api/v1/questions/vectorstore/file/{fileId}`

- **Response**: Cleanup confirmation

## 🔄 **Complete Testing Flow**

### **Step 1: Authentication**

1. Run **Login** request
2. Verify token is stored in `auth_token` variable

### **Step 2: File Upload**

1. Run **Upload File** request
2. Select a PDF or DOCX file
3. Verify `file_id` is stored automatically

### **Step 3: Question Generation**

1. Run **Generate Questions (Streaming)** request
2. Monitor streaming response in Postman console
3. Verify questions are generated correctly

### **Step 4: Vector Store Management**

1. Run **Get Vector Store Statistics** to see embedding data
2. Run **Cleanup File Embeddings** to remove test data

## 📊 **Streaming Response Format**

The question generation endpoint returns Server-Sent Events (SSE):

```
data: {"type":"metadata","data":{"message":"Extracting file content..."},"sessionId":"session_123","timestamp":"2025-01-01T00:00:00.000Z"}

data: {"type":"question","data":{"id":"q_123","type":"MCQ","question":"What is...","options":["A","B","C","D"],"answer":"A","difficulty":"medium"},"sessionId":"session_123","timestamp":"2025-01-01T00:00:00.000Z"}

data: {"type":"complete","data":{"totalQuestions":5,"questionTypes":{"MCQ":3,"SUBJECTIVE":2},"processingTime":2500},"sessionId":"session_123","timestamp":"2025-01-01T00:00:00.000Z"}
```

## 🛡️ **Middleware Features**

### **Authentication Middleware**

- JWT token validation
- User role verification
- Automatic token refresh

### **Validation Middleware**

- Request body validation
- File ID format validation
- Question type validation
- Rate limiting (10 requests/minute)

### **CORS Middleware**

- Cross-origin request handling
- Preflight request support
- Streaming response headers

### **Error Handling Middleware**

- Graceful error responses
- Streaming error handling
- Detailed error logging

## 🧪 **Testing Scenarios**

### **Happy Path Testing**

1. Login → Upload File → Generate Questions → View Results
2. Test different question types individually
3. Test mixed question type generation
4. Verify vector store statistics

### **Error Testing**

1. Invalid file ID format
2. Missing required fields
3. Invalid question types
4. Rate limit exceeded
5. Authentication failures

### **Edge Cases**

1. Large file uploads
2. Empty file content
3. Unsupported file types
4. Network interruptions during streaming

## 📈 **Performance Testing**

### **Rate Limiting**

- Test with multiple rapid requests
- Verify 429 status code after limit exceeded
- Check retry-after header

### **Streaming Performance**

- Monitor response times
- Verify real-time question delivery
- Test with large documents

### **Concurrent Users**

- Test multiple users generating questions simultaneously
- Verify isolation between user sessions

## 🔍 **Debugging Tips**

### **Common Issues**

1. **401 Unauthorized**: Check if auth token is set
2. **400 Bad Request**: Verify request body format
3. **500 Internal Error**: Check server logs
4. **Streaming Issues**: Verify Accept header is set

### **Logging**

- Enable request logging in middleware
- Monitor console output for debugging
- Check vector store statistics

### **Environment Setup**

- Ensure both AI API and Storage API are running
- Verify environment variables are set correctly
- Check network connectivity between services

## 📚 **Additional Resources**

- **API Documentation**: See `SMART_QUESTION_GENERATION.md`
- **Implementation Guide**: See `IMPLEMENTATION_SUMMARY.md`
- **Test Script**: See `test-smart-questions.js`

## 🎯 **Best Practices**

1. **Always authenticate first** before making API calls
2. **Upload files before generating questions**
3. **Use appropriate question types** for your use case
4. **Monitor streaming responses** for real-time feedback
5. **Clean up test data** using cleanup endpoints
6. **Test error scenarios** to ensure robust error handling

This Postman collection provides comprehensive testing coverage for the AI-powered question generation system, ensuring all features work correctly and error handling is robust.
