import dotenv from "dotenv";
dotenv.config();

// Global error handlers for uncaught exceptions and unhandled rejections
// uncaughtException handler (synchronous errors)
process.on("uncaughtException", (err) => {
  console.log("UNCAUGHT EXCEPTION! 💥 Shutting down...");
  console.log(err.name, err.message);
  process.exit(1);
});

import createApp from "./app";
import { connectDatabase, initializeDatabase } from "./config/database";
// Import all models to ensure they are registered with Mongoose
import "./models";

let server: any;

// Main server startup function - connects to database and starts Express server
const startServer = async (): Promise<void> => {
  try {
    // Connect to database with auto-sync
    await connectDatabase();

    // Initialize database to ensure it's ready
    await initializeDatabase();

    const app = createApp();
    const PORT = parseInt(process.env.PORT || "3003", 10); // this is the port for the ai-api
    const HOST = process.env.HOST || "0.0.0.0"; // Bind to all interfaces for Railway

    // Debug: Log the actual port and host being used
    console.log(`🔧 Debug: PORT=${PORT}, HOST=${HOST}`);
    console.log(`🔧 Debug: process.env.PORT=${process.env.PORT}`);
    console.log(`🔧 Debug: process.env.HOST=${process.env.HOST}`);
    console.log(`🔧 Debug: Railway PORT=${process.env.RAILWAY_STATIC_URL}`);
    console.log(
      `🔧 Debug: All env vars with PORT:`,
      Object.keys(process.env).filter((key) => key.includes("PORT"))
    );

    server = app.listen(PORT, HOST, () => {
      console.log(`🚀 AI API running on ${HOST}:${PORT}`);
      console.log(`📝 Environment: ${process.env.NODE_ENV || "development"}`);
      console.log(
        `🔄 Database auto-sync: Collections will be created automatically when needed`
      );
    });
  } catch (error) {
    console.error("Failed to start server:", error);
    process.exit(1);
  }
};

startServer();

// unhandledRejection handler (asynchronous errors)
process.on("unhandledRejection", (err) => {
  console.log("UNHANDLED REJECTION! 💥 Shutting down...");
  console.log((err as Error).name, (err as Error).message);

  // gracefully shut down the server
  if (server) {
    server.close(() => {
      process.exit(1);
    });
  } else {
    process.exit(1);
  }
});
