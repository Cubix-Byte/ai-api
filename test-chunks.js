// Test script to debug chunk retrieval
const { Pinecone } = require("@pinecone-database/pinecone");

async function testChunkRetrieval() {
  try {
    console.log("🔧 Testing chunk retrieval...");

    const pc = new Pinecone({ apiKey: process.env.PINECONE_API_KEY });
    const index = pc.index("teacher-documents");

    // Test query
    const queryResponse = await index.query({
      vector: new Array(3072).fill(0.1), // Dummy vector
      topK: 10,
      includeMetadata: true,
      includeValues: false,
    });

    console.log("📊 Query Results:");
    console.log(`Found ${queryResponse.matches?.length || 0} matches`);

    if (queryResponse.matches && queryResponse.matches.length > 0) {
      queryResponse.matches.forEach((match, i) => {
        console.log(`\nMatch ${i + 1}:`);
        console.log(`- Score: ${match.score}`);
        console.log(`- ID: ${match.id}`);
        console.log(`- Metadata:`, match.metadata);
      });
    }

    // Check index stats
    const stats = await index.describeIndexStats();
    console.log("\n📊 Index Stats:");
    console.log(JSON.stringify(stats, null, 2));
  } catch (error) {
    console.error("❌ Error:", error.message);
  }
}

testChunkRetrieval();
