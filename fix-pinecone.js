const { Pinecone } = require("@pinecone-database/pinecone");
require("dotenv").config();

async function fixPineconeIndex() {
  console.log("🔧 Fixing Pinecone Dimension Mismatch");
  console.log("");

  const pc = new Pinecone({
    apiKey: process.env.PINECONE_API_KEY,
  });

  const indexName = process.env.PINECONE_INDEX_NAME || "teacher-documents";

  try {
    console.log(`📍 Current index: ${indexName}`);
    console.log(
      "📍 Issue: OpenAI embeddings (3072 dims) vs Pinecone index (1024 dims)"
    );
    console.log("");

    // Check if index exists
    const indexList = await pc.listIndexes();
    const indexExists = indexList.indexes?.some(
      (idx) => idx.name === indexName
    );

    if (indexExists) {
      console.log(`🗑️  Deleting existing index: ${indexName}`);
      await pc.deleteIndex(indexName);
      console.log("✅ Index deleted successfully");

      // Wait for deletion to complete
      console.log("⏳ Waiting for deletion to complete (10 seconds)...");
      await new Promise((resolve) => setTimeout(resolve, 10000));
    } else {
      console.log("ℹ️  Index does not exist, will create new one");
    }

    // Create new index with correct dimensions
    console.log(`🆕 Creating new index: ${indexName} with 3072 dimensions`);
    await pc.createIndex({
      name: indexName,
      dimension: 3072, // text-embedding-3-large dimension
      metric: "cosine",
      spec: {
        serverless: {
          cloud: "aws",
          region: "us-east-1",
        },
      },
    });

    console.log("✅ Index created successfully with 3072 dimensions");
    console.log("🎉 Pinecone dimension mismatch fixed!");
    console.log("");
    console.log("📋 Next steps:");
    console.log("1. Restart your AI API server");
    console.log("2. Test question generation again");
    console.log("3. The system will now work with 3072-dimensional embeddings");
  } catch (error) {
    console.error("❌ Error:", error.message);
    console.log("");
    console.log("💡 Alternative solution:");
    console.log("Change the embedding model in smartVectorStore.service.ts:");
    console.log('From: model: "text-embedding-3-large" (3072 dims)');
    console.log('To:   model: "text-embedding-ada-002" (1536 dims)');
  }
}

// Run the fix
fixPineconeIndex()
  .then(() => {
    console.log("🏁 Script completed");
    process.exit(0);
  })
  .catch((error) => {
    console.error("💥 Script failed:", error);
    process.exit(1);
  });
