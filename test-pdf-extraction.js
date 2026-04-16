const fs = require("fs");
const path = require("path");

// Test PDF extraction directly
async function testPdfExtraction() {
  try {
    console.log("🔧 Testing PDF extraction with older version...");

    // Test the require approach
    const pdfParse = require("pdf-parse");
    console.log("✅ pdf-parse imported successfully");
    console.log("📋 pdfParse type:", typeof pdfParse);

    // Read the actual PDF file
    const pdfBuffer = fs.readFileSync("../test.pdf");
    console.log("📋 PDF file size:", pdfBuffer.length, "bytes");

    // Try the direct function call
    try {
      const result = await pdfParse(pdfBuffer);
      console.log("✅ Direct function call worked");
      console.log("📋 Result keys:", Object.keys(result));
      console.log(
        "📋 Text length:",
        result.text ? result.text.length : "No text property"
      );
      console.log(
        "📋 First 200 chars:",
        result.text ? result.text.substring(0, 200) : "No text"
      );
    } catch (e) {
      console.log("❌ Direct function call failed:", e.message);
    }
  } catch (error) {
    console.error("❌ PDF extraction test failed:", error.message);
    console.error("📋 Error details:", error);
  }
}

testPdfExtraction();
