// AI API specific route constants following /ai/api/v1/endpoint pattern
// Each service manages its own API routes independently
// Version can be easily changed from v1 to v2, v3, etc.

export const ROUTES = {
  SERVICE_BASE: "/ai", // Service base path
  API_BASE: "/api", // API base path
  INTERNAL_BASE: "/internal", // Internal API base path
  VERSION: "v1", // API version (can be changed to v2, v3, etc.)

  // Complete base path for current version
  get BASE() {
    return `${this.SERVICE_BASE}${this.API_BASE}/${this.VERSION}`;
  },

  // Internal API base path (no versioning needed for internal APIs)
  get INTERNAL() {
    return `${this.SERVICE_BASE}${this.INTERNAL_BASE}`;
  },

  QUESTIONS: {
    BASE: "/questions", // AI question generation routes
    SUBROUTES: {
      SMART_STREAM_GENERATE: "/generate",
      VECTORSTORE_STATS: "/vectorstore/stats",
      VECTORSTORE_CLEANUP: "/vectorstore/file/:fileId",
    },
  },

  HEALTH: {
    BASE: "/health", // Health check routes
  },

  // Internal API routes (for microservice-to-microservice communication)
  INTERNAL_ROUTES: {
    BASE: "/internal", // Internal API base
    SUBROUTES: {
      HEALTH: "/health",
    },
  },
} as const;
