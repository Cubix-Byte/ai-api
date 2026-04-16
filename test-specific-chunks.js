// Test script to debug the specific file chunk retrieval
const { Pinecone } = require("@pinecone-database/pinecone");

async function testSpecificFileChunks() {
  try {
    console.log("🔧 Testing specific file chunk retrieval...");

    const pc = new Pinecone({ apiKey: process.env.PINECONE_API_KEY });
    const index = pc.index("teacher-documents");

    // Test with the specific file ID that's being used
    const fileId = "68fac05a7bfd520e7ecdf845"; // Resume file
    console.log(`📋 Testing fileId: ${fileId}`);

    // Query for chunks related to this specific file
    const queryResponse = await index.query({
      vector: new Array(3072).fill(0.1), // Dummy vector
      topK: 10,
      includeMetadata: true,
      includeValues: false,
      filter: {
        fileId: { $eq: fileId },
      },
    });

    console.log("📊 File-Specific Query Results:");
    console.log(
      `Found ${queryResponse.matches?.length || 0} matches for file ${fileId}`
    );

    if (queryResponse.matches && queryResponse.matches.length > 0) {
      queryResponse.matches.forEach((match, i) => {
        console.log(`\nMatch ${i + 1}:`);
        console.log(`- Score: ${match.score}`);
        console.log(`- ID: ${match.id}`);
        console.log(`- FileId: ${match.metadata?.fileId}`);
        console.log(
          `- Content Preview: ${match.metadata?.content?.substring(0, 200)}...`
        );
      });
    } else {
      console.log("❌ No chunks found for this specific file!");
    }

    // Also test without filter to see all chunks
    const allChunksResponse = await index.query({
      vector: new Array(3072).fill(0.1),
      topK: 10,
      includeMetadata: true,
      includeValues: false,
    });

    console.log("\n📊 All Chunks Query Results:");
    console.log(
      `Found ${allChunksResponse.matches?.length || 0} total matches`
    );

    if (allChunksResponse.matches && allChunksResponse.matches.length > 0) {
      allChunksResponse.matches.forEach((match, i) => {
        console.log(`\nMatch ${i + 1}:`);
        console.log(`- Score: ${match.score}`);
        console.log(`- ID: ${match.id}`);
        console.log(`- FileId: ${match.metadata?.fileId}`);
        console.log(
          `- Content Preview: ${match.metadata?.content?.substring(0, 100)}...`
        );
      });
    }
  } catch (error) {
    console.error("❌ Error:", error.message);
  }
}

testSpecificFileChunks();
