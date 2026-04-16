# AI Grading Postman Collection Guide

This guide explains how to use the Postman collection to test the AI grading endpoints.

## Setup

### 1. Import Collection and Environment

1. Open Postman
2. Import the collection: `postman_collection_ai_grading.json`
3. Import the environment: `postman_environment_ai_grading.json`
4. Select the "AI Grading Environment" from the environment dropdown

### 2. Configure Variables

Update the environment variables as needed:

- **baseUrl**: AI API URL (default: `http://localhost:3005`)
- **academicApiUrl**: Academic API URL (default: `http://localhost:3003`)
- **authToken**: JWT token from login (get from user-api login endpoint)
- **attemptId**: Valid exam attempt ID (replace with actual ID from your database)
- **examId**: Valid exam ID (replace with actual ID from your database)

## Endpoints

### AI API Endpoints

#### 1. Grade Single Question

- **Method**: `POST`
- **URL**: `{{baseUrl}}/ai/api/v1/grading/grade-question`
- **Description**: Grades a single question-answer pair
- **Auth**: Optional (token in header if needed)

**Request Body**:

**For MCQs/True-False (objective questions):**

```json
{
  "questionId": "string",
  "questionText": "string",
  "correctAnswer": "string | string[]",  // Required for objective questions
  "explanation": "string (optional)",
  "studentAnswer": "string | string[]",
  "questionType": "MCQs" | "True/False",
  "maxMarks": number,
  "difficulty": "Easy" | "Medium" | "Hard" (optional)
}
```

**For Short/Long Answers (subjective questions - file-based):**

```json
{
  "questionId": "string",
  "questionText": "string",
  "studentAnswer": "string | string[]",
  "questionType": "Short Answers" | "Long Answers",
  "maxMarks": number,
  "difficulty": "Easy" | "Medium" | "Hard" (optional),
  "fileIds": ["fileId1", "fileId2"],  // Required for subjective questions
  "filePaths": ["path1", "path2"]  // Alternative to fileIds
}
```

**Note**:

- `correctAnswer` is **optional** - only required for MCQs/True-False (auto-graded)
- For subjective questions, provide `fileIds` or `filePaths` - AI will extract content from files
- AI analyzes source files first, then evaluates student answer against the content

**Response**:

```json
{
  "success": true,
  "message": "Question graded successfully",
  "data": {
    "questionId": "string",
    "marksObtained": number,
    "maxMarks": number,
    "isCorrect": boolean,
    "feedback": "string",
    "gradingNotes": "string",
    "confidence": number
  }
}
```

#### 2. Grade Entire Attempt

- **Method**: `POST`
- **URL**: `{{baseUrl}}/ai/api/v1/grading/grade-attempt`
- **Description**: Grades all questions in an exam attempt
- **Auth**: Optional

**Request Body**:

```json
{
  "attemptId": "string",
  "examId": "string",
  "questions": [
    {
      "questionId": "string",
      "questionText": "string",
      "correctAnswer": "string | string[]",  // Optional - only for MCQs/True-False
      "explanation": "string (optional)",
      "studentAnswer": "string | string[]",
      "questionType": "string",
      "maxMarks": number,
      "difficulty": "string (optional)"
    }
  ],
  "fileIds": ["fileId1", "fileId2"],  // For subjective questions - AI extracts content
  "filePaths": ["path1", "path2"]  // Alternative to fileIds
}
```

**Note**:

- For MCQs/True-False: Include `correctAnswer` (auto-graded)
- For Short/Long Answers: Omit `correctAnswer`, provide `fileIds` instead
- AI extracts content from files once, then grades all questions
- Each question result has independent `marksObtained` (not cumulative)

### Academic API Endpoints

#### 3. Auto-grade Single Attempt

- **Method**: `POST`
- **URL**: `{{academicApiUrl}}/academy/api/v1/grading/auto-grade/:attemptId`
- **Description**: Triggers AI grading for a submitted exam attempt
- **Auth**: Required (Teacher/Admin token)

**Path Parameters**:

- `attemptId`: The ID of the exam attempt to grade

**Response**:

```json
{
  "success": true,
  "message": "Attempt graded successfully using AI",
  "data": {
    "attemptId": "string",
    "totalMarksObtained": number,
    "totalMarks": number,
    "percentage": number,
    "questionsGraded": number
  }
}
```

#### 4. Auto-grade All Attempts for Exam

- **Method**: `POST`
- **URL**: `{{academicApiUrl}}/academy/api/v1/grading/auto-grade-exam/:examId`
- **Description**: Bulk grades all submitted attempts for an exam
- **Auth**: Required (Teacher/Admin token)

**Path Parameters**:

- `examId`: The ID of the exam

**Response**:

```json
{
  "success": true,
  "message": "Graded X of Y attempts",
  "data": {
    "examId": "string",
    "totalAttempts": number,
    "gradedAttempts": number,
    "failedAttempts": number,
    "results": [
      {
        "attemptId": "string",
        "success": boolean,
        "error": "string (if failed)"
      }
    ]
  }
}
```

## Testing Workflow

### Step 1: Get Authentication Token

1. Use the user-api login endpoint to get a JWT token
2. Copy the token and set it in the environment variable `authToken`

### Step 2: Test AI API Directly

1. **Test MCQ Grading**: Use "AI API - Grade MCQ Question"

   - Should return full marks if answer matches
   - No AI call needed (auto-graded)

2. **Test True/False**: Use "AI API - Grade True/False Question"

   - Should return full marks if answer matches
   - No AI call needed (auto-graded)

3. **Test Short Answer**: Use "AI API - Grade Short Answer Question"

   - Uses AI for evaluation with fileIds
   - AI extracts content from files, analyzes it, then grades
   - No correctAnswer needed - AI derives understanding from files
   - May award partial marks based on understanding

4. **Test Long Answer**: Use "AI API - Grade Single Question"

   - Comprehensive AI evaluation with fileIds
   - AI analyzes source files first, then evaluates answer
   - Detailed feedback provided based on source material

5. **Test Full Attempt**: Use "AI API - Grade Entire Attempt"
   - Grades all questions in one call
   - MCQs/True-False: Auto-graded with correctAnswer
   - Short/Long Answers: AI-graded using fileIds
   - Returns per-question results (marksObtained is independent, not cumulative)

### Step 3: Test Academic API Integration

1. **Ensure you have a submitted exam attempt**:

   - Student must have submitted an exam
   - Attempt status should be "Submitted"
   - Get the `attemptId` from the database

2. **Test Single Attempt Grading**:

   - Use "Academic API - Auto-grade Single Attempt"
   - Replace `{{attemptId}}` with actual attempt ID
   - This will:
     - Call AI API for grading
     - Update exam answers in database
     - Update attempt totals
     - Return grading summary

3. **Test Bulk Grading**:
   - Use "Academic API - Auto-grade All Attempts for Exam"
   - Replace `{{examId}}` with actual exam ID
   - This will grade all submitted attempts for that exam

## Sample Data Notes

The collection includes sample requests with realistic data:

1. **Long Answer Example**: Photosynthesis question with `fileIds` - AI extracts content from files
2. **MCQ Example**: Simple multiple choice with `correctAnswer` (auto-graded)
3. **True/False Example**: Boolean question with `correctAnswer` (auto-graded)
4. **Short Answer Example**: Brief explanation with `fileIds` - AI analyzes files then grades
5. **Fill in the Blanks**: Completion question with `correctAnswer` (AI-graded with semantic matching)

**Key Differences**:

- **Objective questions (MCQs/True-False)**: Require `correctAnswer` - auto-graded without AI
- **Subjective questions (Short/Long Answers)**: Use `fileIds` - AI extracts and analyzes files first
- **Fill in the Blanks**: Can use either approach depending on whether `correctAnswer` is provided

## Troubleshooting

### Common Issues

1. **401 Unauthorized**:

   - Check that `authToken` is set correctly
   - Token may have expired - get a new one

2. **404 Not Found**:

   - Verify the API is running on the correct port
   - Check that routes are registered correctly

3. **500 Internal Server Error**:

   - Check API logs for detailed error messages
   - Verify OpenAI API key is configured
   - Ensure database connections are working

4. **AI Grading Fails**:

   - Verify OpenAI API key is set in environment
   - Check API quotas and limits
   - Review error logs in AI API

5. **File Extraction Fails**:
   - Verify `fileIds` are valid and accessible
   - Check storage-api is running and accessible
   - Ensure auth token has permissions to access files
   - Verify fileIds exist in storage-api database
   - Check that files are not deleted or corrupted

### Expected Behavior

- **MCQs and True/False**: Should grade instantly (no AI delay, auto-graded)
- **Subjective Questions with Files**:
  - File extraction: 1-5 seconds per file
  - AI analysis and grading: 3-10 seconds per question
  - Total: 4-15 seconds per question (depending on file size)
- **Full Attempt**:
  - File extraction happens once (shared across questions)
  - MCQs/True-False: Instant
  - Subjective: 4-15 seconds per question
  - Total: 30-120 seconds depending on number of questions and files

## Environment Variables Reference

| Variable       | Default               | Description              |
| -------------- | --------------------- | ------------------------ |
| baseUrl        | http://localhost:3005 | AI API base URL          |
| academicApiUrl | http://localhost:3003 | Academic API base URL    |
| authToken      | (empty)               | JWT authentication token |
| attemptId      | (sample)              | Exam attempt ID          |
| examId         | (sample)              | Exam ID                  |

## Next Steps

1. Replace sample IDs with actual IDs from your database
2. Test with real student answers
3. Verify grading accuracy against teacher grading
4. Monitor performance and adjust AI prompts if needed
