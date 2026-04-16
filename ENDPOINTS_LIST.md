# AI API - Complete Endpoints List

## 🚀 **AI API Endpoints**

### **Base URL**: `http://localhost:3005`

---

## 📋 **Question Generation Endpoints**

### **1. Smart Question Generation (Streaming)**

- **Endpoint**: `POST /ai/api/v1/questions/generate`
- **Description**: Generate AI-powered questions with real-time streaming
- **Content-Type**: `application/json`
- **Accept**: `text/event-stream`
- **Request Body**:
  ```json
  {
    "fileId": "string (required)",
    "questionType": [
      "mcq",
      "subjective",
      "trueFalse",
      "shortAnswer",
      "longAnswer",
      "fillBlanks",
      "fillInTheBlank",
      "open",
      "poll",
      "matching",
      "brainstorming"
    ],
    "customPrompt": "string (optional)",
    "options": {
      "difficulty": "easy|medium|hard",
      "maxQuestions": "number (1-20)",
      "includeExplanations": "boolean"
    }
  }
  ```
- **Response**: Server-Sent Events (SSE) stream
- **Authentication**: Required (Bearer Token)

---

## 🗄️ **Vector Store Management Endpoints**

### **2. Get Vector Store Statistics**

- **Endpoint**: `GET /ai/api/v1/questions/vectorstore/stats`
- **Description**: Retrieve statistics about the vector store
- **Response**:
  ```json
  {
    "success": true,
    "message": "Vector store statistics retrieved",
    "data": {
      "vectorCount": "number",
      "fileCount": "number",
      "indexName": "string",
      "namespace": "string",
      "lastUpdated": "ISO date string"
    }
  }
  ```
- **Authentication**: Required (Bearer Token)

### **3. Cleanup File Embeddings**

- **Endpoint**: `DELETE /ai/api/v1/questions/vectorstore/file/:fileId`
- **Description**: Remove all embeddings for a specific file
- **Parameters**:
  - `fileId` (path parameter): MongoDB ObjectId of the file
- **Response**:
  ```json
  {
    "success": true,
    "message": "File embeddings cleaned up successfully",
    "data": {
      "fileId": "string",
      "deletedVectors": "number"
    }
  }
  ```
- **Authentication**: Required (Bearer Token)

---

## 🏥 **Health & Status Endpoints**

### **4. AI API Health Check**

- **Endpoint**: `GET /health`
- **Description**: Check AI API service health
- **Response**:
  ```json
  {
    "success": true,
    "message": "AI API is healthy",
    "data": {
      "status": "healthy",
      "timestamp": "ISO date string",
      "version": "string",
      "uptime": "number"
    }
  }
  ```
- **Authentication**: Not required

### **5. Internal Health Check**

- **Endpoint**: `GET /internal/health`
- **Description**: Internal health check for monitoring
- **Response**:
  ```json
  {
    "success": true,
    "message": "Internal health check passed",
    "data": {
      "status": "healthy",
      "services": {
        "database": "connected",
        "vectorStore": "connected",
        "openai": "connected"
      }
    }
  }
  ```
- **Authentication**: Required (Bearer Token)

---

## 🔗 **Related API Endpoints**

### **Storage API** (`http://localhost:3004`)

#### **File Upload**

- **Endpoint**: `POST /storage/api/v1/files/upload`
- **Description**: Upload PDF/DOCX files for question generation
- **Content-Type**: `multipart/form-data`
- **Form Data**:
  - `file`: File (PDF/DOCX)
  - `category`: String (optional)
  - `description`: String (optional)
  - `tags`: JSON array (optional)
  - `isPublic`: Boolean (optional)

#### **Get File Metadata**

- **Endpoint**: `GET /storage/api/v1/files/:fileId`
- **Description**: Retrieve file metadata and download URL
- **Parameters**: `fileId` (path parameter)

#### **List Files**

- **Endpoint**: `GET /storage/api/v1/files`
- **Description**: List all uploaded files
- **Query Parameters**:
  - `page`: Number (optional)
  - `limit`: Number (optional)
  - `category`: String (optional)

---

### **User API** (`http://localhost:3002`)

#### **Authentication**

- **Endpoint**: `POST /user/api/v1/auth/login`
- **Description**: User authentication
- **Request Body**:
  ```json
  {
    "username": "string",
    "password": "string",
    "tenantName": "string"
  }
  ```

#### **Refresh Token**

- **Endpoint**: `POST /user/api/v1/auth/refresh`
- **Description**: Refresh authentication token

---

## 📊 **Question Types Supported**

| Type                     | Value            | Description                        |
| ------------------------ | ---------------- | ---------------------------------- |
| Multiple Choice          | `mcq`            | Single correct answer from options |
| Multiple Choice (Plural) | `mcqs`           | Multiple choice questions          |
| Subjective               | `subjective`     | Open-ended questions               |
| Fill in the Blanks       | `fillBlanks`     | Fill missing words                 |
| Fill in the Blank        | `fillInTheBlank` | Fill missing word                  |
| True/False               | `trueFalse`      | Binary choice questions            |
| Short Answer             | `shortAnswer`    | Brief responses                    |
| Long Answer              | `longAnswer`     | Detailed responses                 |
| Open                     | `open`           | Open-ended thinking                |
| Poll                     | `poll`           | Audience engagement                |
| Matching                 | `matching`       | Match related items                |
| Brainstorming            | `brainstorming`  | Creative thinking                  |

---

## 🔐 **Authentication**

All endpoints (except health checks) require authentication:

```bash
Authorization: Bearer <JWT_TOKEN>
```

**Token Requirements**:

- Valid JWT token from User API
- Must include `userId`, `tenantId`, `tenantName`
- Token must not be expired

---

## 📝 **Error Responses**

All endpoints return consistent error format:

```json
{
  "success": false,
  "message": "Error description",
  "data": {
    "error": "Detailed error information",
    "code": "ERROR_CODE",
    "timestamp": "ISO date string"
  }
}
```

**Common HTTP Status Codes**:

- `200`: Success
- `400`: Bad Request
- `401`: Unauthorized
- `403`: Forbidden
- `404`: Not Found
- `429`: Rate Limited
- `500`: Internal Server Error

---

## 🚀 **Quick Start Examples**

### **1. Upload File**

```bash
curl -X POST "http://localhost:3004/storage/api/v1/files/upload" \
  -H "Authorization: Bearer YOUR_TOKEN" \
  -F "file=@document.pdf" \
  -F "category=documents"
```

### **2. Generate Questions**

```bash
curl -X POST "http://localhost:3005/ai/api/v1/questions/generate" \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer YOUR_TOKEN" \
  -d '{
    "fileId": "FILE_ID",
    "questionType": ["mcq", "subjective"],
    "options": {"difficulty": "medium", "maxQuestions": 5}
  }'
```

### **3. Get Vector Stats**

```bash
curl -X GET "http://localhost:3005/ai/api/v1/questions/vectorstore/stats" \
  -H "Authorization: Bearer YOUR_TOKEN"
```

---

## 📚 **Additional Resources**

- [Postman Collection Guide](./POSTMAN_COLLECTION_GUIDE.md)
- [Testing & Integration Guide](./HOW-TO-TEST-AND-INTEGRATE.md)
- [Railway Deployment Guide](./RAILWAY_DEPLOYMENT.md)

---

**Last Updated**: December 2024
