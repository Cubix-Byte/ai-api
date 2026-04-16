#!/bin/bash

# Script to fix Pinecone dimension mismatch
# This will delete the existing index and recreate it with correct dimensions

echo "🔧 Fixing Pinecone Dimension Mismatch"
echo ""

# Configuration
API_BASE_URL="http://localhost:3005"
INDEX_NAME="teacher-documents"  # From your .env file

echo "📍 Current issue:"
echo "   - OpenAI embeddings: 3072 dimensions (text-embedding-3-large)"
echo "   - Pinecone index: 1024 dimensions (incorrect)"
echo ""

echo "🔧 Solution: Delete and recreate Pinecone index with correct dimensions"
echo ""

# Option 1: Use Pinecone Console (Recommended)
echo "📋 **Option 1: Manual Fix via Pinecone Console**"
echo ""
echo "1. Go to Pinecone Console: https://app.pinecone.io/"
echo "2. Find your index: '$INDEX_NAME'"
echo "3. Delete the existing index"
echo "4. The AI API will automatically recreate it with 3072 dimensions"
echo ""

# Option 2: Use Pinecone API
echo "📋 **Option 2: Programmatic Fix**"
echo ""
echo "Run this Node.js script to delete and recreate the index:"
echo ""
cat << 'EOF'
const { Pinecone } = require('@pinecone-database/pinecone');

async function fixPineconeIndex() {
  const pc = new Pinecone({
    apiKey: process.env.PINECONE_API_KEY,
  });

  const indexName = process.env.PINECONE_INDEX_NAME || 'teacher-documents';
  
  try {
    // Delete existing index
    console.log(`Deleting index: ${indexName}`);
    await pc.deleteIndex(indexName);
    console.log('✅ Index deleted successfully');
    
    // Wait for deletion to complete
    console.log('⏳ Waiting for deletion to complete...');
    await new Promise(resolve => setTimeout(resolve, 10000));
    
    // Create new index with correct dimensions
    console.log(`Creating new index: ${indexName} with 3072 dimensions`);
    await pc.createIndex({
      name: indexName,
      dimension: 3072, // text-embedding-3-large dimension
      metric: 'cosine',
      spec: {
        serverless: {
          cloud: 'aws',
          region: 'us-east-1',
        },
      },
    });
    
    console.log('✅ Index created successfully with 3072 dimensions');
    console.log('🎉 Pinecone dimension mismatch fixed!');
    
  } catch (error) {
    console.error('❌ Error:', error.message);
  }
}

fixPineconeIndex();
EOF

echo ""
echo "📋 **Option 3: Change Embedding Model (Alternative)**"
echo ""
echo "If you prefer to keep the existing index, change the embedding model:"
echo ""
echo "In ai-api/src/services/smartVectorStore.service.ts, line 37:"
echo "Change from:"
echo "  model: 'text-embedding-3-large',  // 3072 dimensions"
echo "To:"
echo "  model: 'text-embedding-ada-002',  // 1536 dimensions"
echo ""

echo "🎯 **Recommended Action:**"
echo "1. Use Option 1 (Pinecone Console) - fastest and safest"
echo "2. Delete the existing index"
echo "3. Restart the AI API"
echo "4. The system will automatically create a new index with 3072 dimensions"
echo ""

echo "✅ After fixing, your question generation will work perfectly!"
