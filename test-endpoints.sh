#!/bin/bash

# Test script for AI API Question Generation Endpoint
# Tests the /ai/api/v1/questions/generate endpoint

echo "🚀 Starting AI API Question Generation Tests"
echo ""

# Configuration
API_BASE_URL="http://localhost:3005"
TEST_ENDPOINT="$API_BASE_URL/ai/api/v1/questions/generate"

echo "📍 Testing endpoint: $TEST_ENDPOINT"
echo ""

# Test 1: Health Check
echo "🔍 Testing Health Check..."
curl -s -o /dev/null -w "Health Check Status: %{http_code}\n" "$API_BASE_URL/health" || echo "❌ Health check failed - server may not be running"
echo ""

# Test 2: Test Route
echo "🔧 Testing Debug Test Route..."
curl -X POST "$API_BASE_URL/ai/api/v1/questions/test" \
  -H "Content-Type: application/json" \
  -d '{}' \
  -w "\nStatus: %{http_code}\n" \
  -s || echo "❌ Test route failed"
echo ""

# Test 3: Valid Question Generation - Basic MCQ
echo "📝 Testing Basic MCQ Generation..."
curl -X POST "$TEST_ENDPOINT" \
  -H "Content-Type: application/json" \
  -H "Accept: text/event-stream" \
  -d '{
    "fileId": "test-file-id-1",
    "questionType": ["mcq"],
    "options": {
      "difficulty": "medium",
      "maxQuestions": 3,
      "includeExplanations": true
    }
  }' \
  -w "\nStatus: %{http_code}\n" \
  -s --max-time 30 || echo "❌ Basic MCQ test failed"
echo ""

# Test 4: Multiple Question Types
echo "📝 Testing Multiple Question Types..."
curl -X POST "$TEST_ENDPOINT" \
  -H "Content-Type: application/json" \
  -H "Accept: text/event-stream" \
  -d '{
    "fileId": "test-file-id-2",
    "questionType": ["mcq", "subjective"],
    "customPrompt": "Generate questions that test understanding of key concepts",
    "options": {
      "difficulty": "hard",
      "maxQuestions": 5,
      "includeExplanations": true
    }
  }' \
  -w "\nStatus: %{http_code}\n" \
  -s --max-time 30 || echo "❌ Multiple question types test failed"
echo ""

# Test 5: Error Case - Missing File ID
echo "🚨 Testing Error Case - Missing File ID..."
curl -X POST "$TEST_ENDPOINT" \
  -H "Content-Type: application/json" \
  -d '{
    "questionType": ["mcq"],
    "options": {
      "difficulty": "medium"
    }
  }' \
  -w "\nStatus: %{http_code}\n" \
  -s || echo "❌ Error case test failed"
echo ""

# Test 6: Error Case - Invalid Question Type
echo "🚨 Testing Error Case - Invalid Question Type..."
curl -X POST "$TEST_ENDPOINT" \
  -H "Content-Type: application/json" \
  -d '{
    "fileId": "test-file-id",
    "questionType": ["invalid-type"],
    "options": {
      "difficulty": "medium"
    }
  }' \
  -w "\nStatus: %{http_code}\n" \
  -s || echo "❌ Invalid question type test failed"
echo ""

# Test 7: All Question Types
echo "📝 Testing All Question Types..."
curl -X POST "$TEST_ENDPOINT" \
  -H "Content-Type: application/json" \
  -H "Accept: text/event-stream" \
  -d '{
    "fileId": "test-file-id-3",
    "questionType": ["mcq", "subjective", "fillBlanks", "trueFalse"],
    "customPrompt": "Create comprehensive questions covering all types",
    "options": {
      "difficulty": "medium",
      "maxQuestions": 8,
      "includeExplanations": true
    }
  }' \
  -w "\nStatus: %{http_code}\n" \
  -s --max-time 30 || echo "❌ All question types test failed"
echo ""

echo "✅ All tests completed!"
echo ""
echo "📊 Test Summary:"
echo "- Health Check: Tested server availability"
echo "- Test Route: Tested basic endpoint functionality"
echo "- Valid Cases: Tested question generation with valid inputs"
echo "- Error Cases: Tested error handling with invalid inputs"
echo ""
echo "💡 Note: Some tests may fail if the server is not running or if fileId doesn't exist in the database"
