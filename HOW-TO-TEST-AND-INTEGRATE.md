# AI API - Testing & React.js Integration Guide

## 📋 **Overview**

This guide covers how to test the AI API and integrate it with a React.js frontend application for AI-powered question generation.

## 🚀 **Quick Start**

### **1. Prerequisites**

- Node.js (v16+)
- React.js application
- AI API running on `http://localhost:3005`
- Storage API running on `http://localhost:3004`
- User API running on `http://localhost:3002`

### **2. API Endpoints Overview**

| Endpoint                                        | Method | Description                       |
| ----------------------------------------------- | ------ | --------------------------------- |
| `/ai/api/v1/questions/generate`                 | POST   | Generate questions with streaming |
| `/ai/api/v1/questions/vectorstore/stats`        | GET    | Get vector store statistics       |
| `/ai/api/v1/questions/vectorstore/file/:fileId` | DELETE | Cleanup file embeddings           |
| `/health`                                       | GET    | Health check                      |

## 🧪 **Testing the API**

### **Method 1: Using Postman Collection**

1. **Import Collection**

   ```bash
   # Import the collection file
   postman_collection_smart_questions.json
   postman_environment_smart_questions.json
   ```

2. **Set Environment Variables**

   - `base_url`: `http://localhost:3005`
   - `storage_base_url`: `http://localhost:3004`

3. **Test Flow**
   ```
   1. Authentication → Login
   2. File Management → Upload File
   3. AI Question Generation → Generate Questions
   4. Vector Store Management → Get Stats
   ```

### **Method 2: Using cURL Commands**

#### **1. Upload File to Storage API**

```bash
curl -X POST "http://localhost:3004/storage/api/v1/files/upload" \
  -H "Authorization: Bearer YOUR_JWT_TOKEN" \
  -F "file=@/path/to/your/document.pdf" \
  -F "category=documents" \
  -F "description=Test document for AI questions"
```

#### **2. Generate Questions**

```bash
curl -X POST "http://localhost:3005/ai/api/v1/questions/generate" \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer YOUR_JWT_TOKEN" \
  -d '{
    "fileId": "YOUR_FILE_ID",
    "questionType": ["mcq", "subjective", "trueFalse"],
    "customPrompt": "Generate questions that test understanding of key concepts",
    "options": {
      "difficulty": "medium",
      "maxQuestions": 5,
      "includeExplanations": true
    }
  }'
```

#### **3. Get Vector Store Stats**

```bash
curl -X GET "http://localhost:3005/ai/api/v1/questions/vectorstore/stats" \
  -H "Authorization: Bearer YOUR_JWT_TOKEN"
```

### **Method 3: Using JavaScript/Node.js**

```javascript
// test-api.js
const axios = require("axios");

const API_BASE = "http://localhost:3005";
const STORAGE_BASE = "http://localhost:3004";

async function testAIAPI() {
  try {
    // 1. Upload file
    const formData = new FormData();
    formData.append("file", fileBlob);
    formData.append("category", "documents");

    const uploadResponse = await axios.post(
      `${STORAGE_BASE}/storage/api/v1/files/upload`,
      formData,
      { headers: { Authorization: `Bearer ${token}` } }
    );

    const fileId = uploadResponse.data.data._id;

    // 2. Generate questions
    const questionResponse = await axios.post(
      `${API_BASE}/ai/api/v1/questions/generate`,
      {
        fileId,
        questionType: ["mcq", "subjective"],
        options: { difficulty: "medium", maxQuestions: 3 },
      },
      { headers: { Authorization: `Bearer ${token}` } }
    );

    console.log("Questions generated:", questionResponse.data);
  } catch (error) {
    console.error("API Test failed:", error.response?.data || error.message);
  }
}
```

## ⚛️ **React.js Integration**

### **1. Setup React Application**

```bash
# Create new React app
npx create-react-app ai-question-generator
cd ai-question-generator

# Install required dependencies
npm install axios
npm install @types/axios  # if using TypeScript
```

### **2. Environment Configuration**

Create `.env` file:

```env
REACT_APP_AI_API_URL=http://localhost:3005
REACT_APP_STORAGE_API_URL=http://localhost:3004
REACT_APP_USER_API_URL=http://localhost:3002
```

### **3. API Service Layer**

Create `src/services/apiService.js`:

```javascript
import axios from "axios";

const AI_API_URL = process.env.REACT_APP_AI_API_URL;
const STORAGE_API_URL = process.env.REACT_APP_STORAGE_API_URL;
const USER_API_URL = process.env.REACT_APP_USER_API_URL;

// Create axios instances
const aiApi = axios.create({
  baseURL: AI_API_URL,
  headers: {
    "Content-Type": "application/json",
  },
});

const storageApi = axios.create({
  baseURL: STORAGE_API_URL,
  headers: {
    "Content-Type": "multipart/form-data",
  },
});

const userApi = axios.create({
  baseURL: USER_API_URL,
  headers: {
    "Content-Type": "application/json",
  },
});

// Add auth interceptor
const addAuthInterceptor = (apiInstance) => {
  apiInstance.interceptors.request.use((config) => {
    const token = localStorage.getItem("authToken");
    if (token) {
      config.headers.Authorization = `Bearer ${token}`;
    }
    return config;
  });
};

addAuthInterceptor(aiApi);
addAuthInterceptor(storageApi);
addAuthInterceptor(userApi);

// API Methods
export const apiService = {
  // Authentication
  async login(credentials) {
    const response = await userApi.post("/user/api/v1/auth/login", credentials);
    return response.data;
  },

  // File Management
  async uploadFile(file, metadata = {}) {
    const formData = new FormData();
    formData.append("file", file);
    formData.append("category", metadata.category || "documents");
    formData.append("description", metadata.description || "");

    const response = await storageApi.post(
      "/storage/api/v1/files/upload",
      formData
    );
    return response.data;
  },

  async getFileMetadata(fileId) {
    const response = await storageApi.get(`/storage/api/v1/files/${fileId}`);
    return response.data;
  },

  // AI Question Generation
  async generateQuestions(requestData) {
    const response = await aiApi.post(
      "/ai/api/v1/questions/generate",
      requestData
    );
    return response.data;
  },

  // Streaming Questions (Server-Sent Events)
  async generateQuestionsStream(requestData, onChunk) {
    const token = localStorage.getItem("authToken");

    const response = await fetch(`${AI_API_URL}/ai/api/v1/questions/generate`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
        Accept: "text/event-stream",
        "Cache-Control": "no-cache",
      },
      body: JSON.stringify(requestData),
    });

    const reader = response.body.getReader();
    const decoder = new TextDecoder();

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      const chunk = decoder.decode(value);
      const lines = chunk.split("\n");

      for (const line of lines) {
        if (line.startsWith("data: ")) {
          try {
            const data = JSON.parse(line.slice(6));
            onChunk(data);
          } catch (e) {
            console.error("Error parsing SSE data:", e);
          }
        }
      }
    }
  },

  // Vector Store Management
  async getVectorStoreStats() {
    const response = await aiApi.get("/ai/api/v1/questions/vectorstore/stats");
    return response.data;
  },

  async cleanupFileEmbeddings(fileId) {
    const response = await aiApi.delete(
      `/ai/api/v1/questions/vectorstore/file/${fileId}`
    );
    return response.data;
  },
};
```

### **4. React Components**

#### **File Upload Component**

Create `src/components/FileUpload.js`:

```javascript
import React, { useState } from "react";
import { apiService } from "../services/apiService";

const FileUpload = ({ onFileUploaded }) => {
  const [file, setFile] = useState(null);
  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(0);

  const handleFileChange = (e) => {
    const selectedFile = e.target.files[0];
    if (
      selectedFile &&
      (selectedFile.type === "application/pdf" ||
        selectedFile.type ===
          "application/vnd.openxmlformats-officedocument.wordprocessingml.document")
    ) {
      setFile(selectedFile);
    } else {
      alert("Please select a PDF or DOCX file");
    }
  };

  const handleUpload = async () => {
    if (!file) return;

    setUploading(true);
    try {
      const result = await apiService.uploadFile(file, {
        category: "documents",
        description: "Document for AI question generation",
      });

      onFileUploaded(result.data);
      setUploadProgress(100);
    } catch (error) {
      console.error("Upload failed:", error);
      alert(
        "Upload failed: " + (error.response?.data?.message || error.message)
      );
    } finally {
      setUploading(false);
    }
  };

  return (
    <div className="file-upload">
      <h3>Upload Document</h3>
      <input
        type="file"
        accept=".pdf,.docx"
        onChange={handleFileChange}
        disabled={uploading}
      />
      <button onClick={handleUpload} disabled={!file || uploading}>
        {uploading ? "Uploading..." : "Upload File"}
      </button>
      {uploadProgress > 0 && (
        <div className="progress">
          <div
            className="progress-bar"
            style={{ width: `${uploadProgress}%` }}
          />
        </div>
      )}
    </div>
  );
};

export default FileUpload;
```

#### **Question Generation Component**

Create `src/components/QuestionGenerator.js`:

```javascript
import React, { useState } from "react";
import { apiService } from "../services/apiService";

const QUESTION_TYPES = [
  { value: "mcq", label: "Multiple Choice" },
  { value: "subjective", label: "Subjective" },
  { value: "trueFalse", label: "True/False" },
  { value: "shortAnswer", label: "Short Answer" },
  { value: "longAnswer", label: "Long Answer" },
  { value: "fillBlanks", label: "Fill in the Blanks" },
  { value: "matching", label: "Matching" },
  { value: "brainstorming", label: "Brainstorming" },
];

const QuestionGenerator = ({ fileId }) => {
  const [selectedTypes, setSelectedTypes] = useState(["mcq", "subjective"]);
  const [customPrompt, setCustomPrompt] = useState("");
  const [difficulty, setDifficulty] = useState("medium");
  const [maxQuestions, setMaxQuestions] = useState(5);
  const [includeExplanations, setIncludeExplanations] = useState(true);
  const [generating, setGenerating] = useState(false);
  const [questions, setQuestions] = useState([]);
  const [streamingData, setStreamingData] = useState([]);

  const handleTypeChange = (type) => {
    setSelectedTypes((prev) =>
      prev.includes(type) ? prev.filter((t) => t !== type) : [...prev, type]
    );
  };

  const handleGenerate = async () => {
    if (!fileId || selectedTypes.length === 0) return;

    setGenerating(true);
    setQuestions([]);
    setStreamingData([]);

    const requestData = {
      fileId,
      questionType: selectedTypes,
      customPrompt: customPrompt || undefined,
      options: {
        difficulty,
        maxQuestions,
        includeExplanations,
      },
    };

    try {
      await apiService.generateQuestionsStream(requestData, (chunk) => {
        setStreamingData((prev) => [...prev, chunk]);

        if (chunk.type === "question") {
          setQuestions((prev) => [...prev, chunk.data]);
        }
      });
    } catch (error) {
      console.error("Generation failed:", error);
      alert(
        "Question generation failed: " + (error.message || "Unknown error")
      );
    } finally {
      setGenerating(false);
    }
  };

  return (
    <div className="question-generator">
      <h3>Generate Questions</h3>

      {/* Question Type Selection */}
      <div className="question-types">
        <h4>Question Types:</h4>
        {QUESTION_TYPES.map((type) => (
          <label key={type.value}>
            <input
              type="checkbox"
              checked={selectedTypes.includes(type.value)}
              onChange={() => handleTypeChange(type.value)}
            />
            {type.label}
          </label>
        ))}
      </div>

      {/* Options */}
      <div className="options">
        <div>
          <label>Custom Prompt:</label>
          <textarea
            value={customPrompt}
            onChange={(e) => setCustomPrompt(e.target.value)}
            placeholder="Optional custom instructions..."
          />
        </div>

        <div>
          <label>Difficulty:</label>
          <select
            value={difficulty}
            onChange={(e) => setDifficulty(e.target.value)}
          >
            <option value="easy">Easy</option>
            <option value="medium">Medium</option>
            <option value="hard">Hard</option>
          </select>
        </div>

        <div>
          <label>Max Questions:</label>
          <input
            type="number"
            min="1"
            max="20"
            value={maxQuestions}
            onChange={(e) => setMaxQuestions(parseInt(e.target.value))}
          />
        </div>

        <label>
          <input
            type="checkbox"
            checked={includeExplanations}
            onChange={(e) => setIncludeExplanations(e.target.checked)}
          />
          Include Explanations
        </label>
      </div>

      <button
        onClick={handleGenerate}
        disabled={generating || selectedTypes.length === 0}
      >
        {generating ? "Generating..." : "Generate Questions"}
      </button>

      {/* Streaming Progress */}
      {generating && (
        <div className="streaming-progress">
          <h4>Generation Progress:</h4>
          {streamingData.map((chunk, index) => (
            <div key={index} className="stream-chunk">
              <strong>{chunk.type}:</strong> {JSON.stringify(chunk.data)}
            </div>
          ))}
        </div>
      )}

      {/* Generated Questions */}
      {questions.length > 0 && (
        <div className="generated-questions">
          <h4>Generated Questions ({questions.length}):</h4>
          {questions.map((question, index) => (
            <div key={index} className="question">
              <h5>
                Question {index + 1} ({question.type}):
              </h5>
              <p>{question.question}</p>

              {question.options && (
                <ul>
                  {question.options.map((option, optIndex) => (
                    <li key={optIndex}>{option}</li>
                  ))}
                </ul>
              )}

              {question.answer && (
                <p>
                  <strong>Answer:</strong> {question.answer}
                </p>
              )}

              {question.explanation && (
                <p>
                  <strong>Explanation:</strong> {question.explanation}
                </p>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
};

export default QuestionGenerator;
```

#### **Main App Component**

Update `src/App.js`:

```javascript
import React, { useState, useEffect } from "react";
import { apiService } from "./services/apiService";
import FileUpload from "./components/FileUpload";
import QuestionGenerator from "./components/QuestionGenerator";
import "./App.css";

function App() {
  const [isAuthenticated, setIsAuthenticated] = useState(false);
  const [uploadedFile, setUploadedFile] = useState(null);
  const [vectorStats, setVectorStats] = useState(null);

  useEffect(() => {
    // Check if user is already authenticated
    const token = localStorage.getItem("authToken");
    if (token) {
      setIsAuthenticated(true);
      loadVectorStats();
    }
  }, []);

  const handleLogin = async (credentials) => {
    try {
      const result = await apiService.login(credentials);
      localStorage.setItem("authToken", result.data.token);
      setIsAuthenticated(true);
      loadVectorStats();
    } catch (error) {
      console.error("Login failed:", error);
      alert(
        "Login failed: " + (error.response?.data?.message || error.message)
      );
    }
  };

  const loadVectorStats = async () => {
    try {
      const stats = await apiService.getVectorStoreStats();
      setVectorStats(stats.data);
    } catch (error) {
      console.error("Failed to load vector stats:", error);
    }
  };

  const handleFileUploaded = (fileData) => {
    setUploadedFile(fileData);
    loadVectorStats(); // Refresh stats after upload
  };

  const handleLogout = () => {
    localStorage.removeItem("authToken");
    setIsAuthenticated(false);
    setUploadedFile(null);
    setVectorStats(null);
  };

  if (!isAuthenticated) {
    return (
      <div className="App">
        <h1>AI Question Generator</h1>
        <LoginForm onLogin={handleLogin} />
      </div>
    );
  }

  return (
    <div className="App">
      <header>
        <h1>AI Question Generator</h1>
        <button onClick={handleLogout}>Logout</button>
      </header>

      <main>
        <FileUpload onFileUploaded={handleFileUploaded} />

        {uploadedFile && <QuestionGenerator fileId={uploadedFile._id} />}

        {vectorStats && (
          <div className="vector-stats">
            <h3>Vector Store Statistics</h3>
            <p>Total Vectors: {vectorStats.vectorCount}</p>
            <p>Files Processed: {vectorStats.fileCount}</p>
            <p>Index: {vectorStats.indexName}</p>
          </div>
        )}
      </main>
    </div>
  );
}

// Simple login form component
const LoginForm = ({ onLogin }) => {
  const [credentials, setCredentials] = useState({
    username: "",
    password: "",
    tenantName: "",
  });

  const handleSubmit = (e) => {
    e.preventDefault();
    onLogin(credentials);
  };

  return (
    <form onSubmit={handleSubmit}>
      <h2>Login</h2>
      <input
        type="text"
        placeholder="Username"
        value={credentials.username}
        onChange={(e) =>
          setCredentials({ ...credentials, username: e.target.value })
        }
        required
      />
      <input
        type="password"
        placeholder="Password"
        value={credentials.password}
        onChange={(e) =>
          setCredentials({ ...credentials, password: e.target.value })
        }
        required
      />
      <input
        type="text"
        placeholder="Tenant Name"
        value={credentials.tenantName}
        onChange={(e) =>
          setCredentials({ ...credentials, tenantName: e.target.value })
        }
        required
      />
      <button type="submit">Login</button>
    </form>
  );
};

export default App;
```

### **5. CSS Styling**

Create `src/App.css`:

```css
.App {
  max-width: 1200px;
  margin: 0 auto;
  padding: 20px;
}

header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 30px;
  padding-bottom: 20px;
  border-bottom: 2px solid #eee;
}

.file-upload,
.question-generator {
  background: #f9f9f9;
  padding: 20px;
  border-radius: 8px;
  margin-bottom: 20px;
}

.question-types {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(200px, 1fr));
  gap: 10px;
  margin-bottom: 20px;
}

.question-types label {
  display: flex;
  align-items: center;
  gap: 8px;
}

.options {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(250px, 1fr));
  gap: 15px;
  margin-bottom: 20px;
}

.options textarea {
  width: 100%;
  min-height: 80px;
  padding: 8px;
  border: 1px solid #ddd;
  border-radius: 4px;
}

.streaming-progress {
  background: #e3f2fd;
  padding: 15px;
  border-radius: 4px;
  margin: 20px 0;
  max-height: 200px;
  overflow-y: auto;
}

.stream-chunk {
  margin-bottom: 8px;
  font-size: 14px;
}

.generated-questions {
  margin-top: 30px;
}

.question {
  background: white;
  padding: 15px;
  border-radius: 4px;
  margin-bottom: 15px;
  border-left: 4px solid #2196f3;
}

.question h5 {
  margin-top: 0;
  color: #2196f3;
}

.question ul {
  margin: 10px 0;
  padding-left: 20px;
}

.vector-stats {
  background: #f0f8ff;
  padding: 15px;
  border-radius: 4px;
  margin-top: 20px;
}

button {
  background: #2196f3;
  color: white;
  border: none;
  padding: 10px 20px;
  border-radius: 4px;
  cursor: pointer;
  font-size: 14px;
}

button:hover {
  background: #1976d2;
}

button:disabled {
  background: #ccc;
  cursor: not-allowed;
}

input,
select,
textarea {
  padding: 8px;
  border: 1px solid #ddd;
  border-radius: 4px;
  font-size: 14px;
}

form {
  max-width: 400px;
  margin: 0 auto;
  display: flex;
  flex-direction: column;
  gap: 15px;
}
```

## 🔧 **Testing Checklist**

### **API Testing**

- [ ] Authentication works
- [ ] File upload successful
- [ ] Question generation with different types
- [ ] Streaming responses work
- [ ] Error handling works
- [ ] Vector store stats accessible

### **React Integration Testing**

- [ ] Login/logout flow
- [ ] File upload component
- [ ] Question generation component
- [ ] Real-time streaming updates
- [ ] Error states handled
- [ ] Responsive design

## 🚀 **Deployment Considerations**

### **Environment Variables**

```env
# Production
REACT_APP_AI_API_URL=https://your-ai-api.com
REACT_APP_STORAGE_API_URL=https://your-storage-api.com
REACT_APP_USER_API_URL=https://your-user-api.com
```

### **CORS Configuration**

Ensure your APIs have proper CORS settings for your React app domain.

### **Error Handling**

Implement comprehensive error handling for:

- Network failures
- Authentication errors
- File upload failures
- Question generation errors

## 📚 **Additional Resources**

- [React.js Documentation](https://reactjs.org/docs)
- [Axios Documentation](https://axios-http.com/docs/intro)
- [Server-Sent Events Guide](https://developer.mozilla.org/en-US/docs/Web/API/Server-sent_events)
- [Postman Collection Guide](./POSTMAN_COLLECTION_GUIDE.md)

---

**Happy coding! 🎉**
