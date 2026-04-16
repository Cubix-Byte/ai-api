#!/usr/bin/env node

/**
 * Test script for AI API Question Generation Endpoint
 * Tests the /api/v1/questions/generate endpoint with our improved file processing
 */

import axios from 'axios';
import fs from 'fs';
import path from 'path';

// Configuration
const API_BASE_URL = process.env.AI_API_URL || 'http://localhost:3003';
const TEST_ENDPOINT = `${API_BASE_URL}/api/v1/questions/generate`;

// Test data
const testCases = [
  {
    name: "Basic MCQ Generation Test",
    payload: {
      fileId: "test-file-id-1",
      questionType: ["mcq"],
      options: {
        difficulty: "medium",
        maxQuestions: 3,
        includeExplanations: true
      }
    }
  },
  {
    name: "Multiple Question Types Test",
    payload: {
      fileId: "test-file-id-2", 
      questionType: ["mcq", "subjective"],
      customPrompt: "Generate questions that test understanding of key concepts",
      options: {
        difficulty: "hard",
        maxQuestions: 5,
        includeExplanations: true
      }
    }
  },
  {
    name: "All Question Types Test",
    payload: {
      fileId: "test-file-id-3",
      questionType: ["mcq", "subjective", "fillBlanks", "trueFalse"],
      customPrompt: "Create comprehensive questions covering all types",
      options: {
        difficulty: "medium",
        maxQuestions: 8,
        includeExplanations: true
      }
    }
  }
];

// Error test cases
const errorTestCases = [
  {
    name: "Missing File ID Test",
    payload: {
      questionType: ["mcq"],
      options: { difficulty: "medium" }
    },
    expectedError: "File ID is required"
  },
  {
    name: "Invalid Question Type Test", 
    payload: {
      fileId: "test-file-id",
      questionType: ["invalid-type"],
      options: { difficulty: "medium" }
    },
    expectedError: "Invalid question types"
  },
  {
    name: "Empty Question Type Test",
    payload: {
      fileId: "test-file-id",
      questionType: [],
      options: { difficulty: "medium" }
    },
    expectedError: "Question type array is required"
  }
];

/**
 * Test the question generation endpoint
 */
async function testQuestionGeneration() {
  console.log('🚀 Starting AI API Question Generation Tests\n');
  console.log(`📍 Testing endpoint: ${TEST_ENDPOINT}\n`);

  // Test 1: Health check
  await testHealthCheck();

  // Test 2: Valid test cases
  await testValidCases();

  // Test 3: Error cases
  await testErrorCases();

  // Test 4: Test route
  await testTestRoute();

  console.log('\n✅ All tests completed!');
}

/**
 * Test health check endpoint
 */
async function testHealthCheck() {
  console.log('🔍 Testing Health Check...');
  
  try {
    const response = await axios.get(`${API_BASE_URL}/health`, {
      timeout: 5000
    });
    
    if (response.status === 200) {
      console.log('✅ Health check passed');
    } else {
      console.log('❌ Health check failed:', response.status);
    }
  } catch (error: any) {
    console.log('❌ Health check failed:', error.message);
  }
  
  console.log('');
}

/**
 * Test valid question generation cases
 */
async function testValidCases() {
  console.log('📝 Testing Valid Question Generation Cases...\n');

  for (const testCase of testCases) {
    console.log(`🧪 Test: ${testCase.name}`);
    
    try {
      const response = await axios.post(TEST_ENDPOINT, testCase.payload, {
        headers: {
          'Content-Type': 'application/json',
          'Accept': 'text/event-stream'
        },
        timeout: 30000
      });

      console.log(`✅ Status: ${response.status}`);
      console.log(`📊 Response Headers:`, {
        'content-type': response.headers['content-type'],
        'cache-control': response.headers['cache-control']
      });

      // For streaming responses, we might get partial data
      if (response.data) {
        console.log(`📄 Response Preview:`, JSON.stringify(response.data).substring(0, 200) + '...');
      }

    } catch (error: any) {
      if (error.response) {
        console.log(`❌ Error Status: ${error.response.status}`);
        console.log(`❌ Error Data:`, error.response.data);
      } else {
        console.log(`❌ Network Error:`, error.message);
      }
    }
    
    console.log('');
  }
}

/**
 * Test error cases
 */
async function testErrorCases() {
  console.log('🚨 Testing Error Cases...\n');

  for (const testCase of errorTestCases) {
    console.log(`🧪 Test: ${testCase.name}`);
    
    try {
      const response = await axios.post(TEST_ENDPOINT, testCase.payload, {
        headers: {
          'Content-Type': 'application/json'
        },
        timeout: 10000
      });

      // If we get here, the test should have failed
      console.log(`❌ Expected error but got success: ${response.status}`);

    } catch (error: any) {
      if (error.response) {
        const status = error.response.status;
        const data = error.response.data;
        
        console.log(`✅ Expected Error Status: ${status}`);
        console.log(`✅ Error Message:`, data.message || data.error || 'Unknown error');
        
        // Check if the error message contains expected text
        if (testCase.expectedError && 
            (data.message?.includes(testCase.expectedError) || 
             data.error?.includes(testCase.expectedError))) {
          console.log(`✅ Error message matches expected: "${testCase.expectedError}"`);
        } else {
          console.log(`⚠️  Error message doesn't match expected: "${testCase.expectedError}"`);
        }
      } else {
        console.log(`❌ Network Error:`, error.message);
      }
    }
    
    console.log('');
  }
}

/**
 * Test the debug test route
 */
async function testTestRoute() {
  console.log('🔧 Testing Debug Test Route...\n');
  
  try {
    const response = await axios.post(`${API_BASE_URL}/api/v1/questions/test`, {}, {
      headers: {
        'Content-Type': 'application/json'
      },
      timeout: 5000
    });

    console.log(`✅ Test Route Status: ${response.status}`);
    console.log(`✅ Test Route Response:`, response.data);

  } catch (error: any) {
    if (error.response) {
      console.log(`❌ Test Route Error Status: ${error.response.status}`);
      console.log(`❌ Test Route Error Data:`, error.response.data);
    } else {
      console.log(`❌ Test Route Network Error:`, error.message);
    }
  }
  
  console.log('');
}

/**
 * Create a sample test file for file processing testing
 */
async function createSampleTestFile() {
  console.log('📄 Creating Sample Test File...\n');
  
  const sampleContent = `
# Sample Document for Question Generation Testing

## Introduction
This is a sample document created for testing the AI question generation system. It contains various types of content that should be processed correctly by our enhanced file processing pipeline.

## Key Concepts

### Machine Learning
Machine learning is a subset of artificial intelligence that focuses on algorithms that can learn from data. There are three main types:

1. **Supervised Learning**: Uses labeled training data
2. **Unsupervised Learning**: Finds patterns in unlabeled data  
3. **Reinforcement Learning**: Learns through interaction with environment

### Neural Networks
Neural networks are computing systems inspired by biological neural networks. They consist of:

- **Input Layer**: Receives data
- **Hidden Layers**: Process information
- **Output Layer**: Produces results

### Deep Learning
Deep learning uses neural networks with multiple hidden layers to model complex patterns in data.

## Applications
Machine learning has many applications including:
- Image recognition
- Natural language processing
- Recommendation systems
- Autonomous vehicles

## Conclusion
This document demonstrates the capabilities of our enhanced file processing system for generating educational questions.
`;

  const testFilePath = path.join(process.cwd(), 'test-sample.txt');
  
  try {
    fs.writeFileSync(testFilePath, sampleContent);
    console.log(`✅ Sample test file created: ${testFilePath}`);
    console.log(`📊 File size: ${fs.statSync(testFilePath).size} bytes`);
  } catch (error: any) {
    console.log(`❌ Failed to create test file:`, error.message);
  }
  
  console.log('');
}

/**
 * Test file processing service directly
 */
async function testFileProcessingService() {
  console.log('🔧 Testing File Processing Service...\n');
  
  try {
    // This would require importing the service in a Node.js environment
    console.log('ℹ️  File processing service test requires Node.js environment');
    console.log('ℹ️  To test file processing, run the API server and use the endpoints');
  } catch (error: any) {
    console.log(`❌ File processing test error:`, error.message);
  }
  
  console.log('');
}

// Run the tests
if (require.main === module) {
  testQuestionGeneration()
    .then(() => {
      console.log('🎉 Test suite completed successfully!');
      process.exit(0);
    })
    .catch((error) => {
      console.error('💥 Test suite failed:', error);
      process.exit(1);
    });
}

export { testQuestionGeneration, createSampleTestFile };
