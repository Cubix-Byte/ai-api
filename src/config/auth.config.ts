import {
  JWTHelper,
  createAuthMiddleware,
  sendErrorResponse,
} from "../utils/shared-lib-imports";

// Initialize JWT Helper with environment configuration for AI API
// Must match User API JWT settings for token validation
export const jwtHelper = new JWTHelper({
  jwtSecret:
    process.env.JWT_SECRET || "your-jwt-secret-key-change-in-production",
  jwtRefreshSecret:
    process.env.JWT_REFRESH_SECRET || "your-super-secret-refresh-key",
  jwtExpiresIn: process.env.JWT_EXPIRES_IN || "2h",
  jwtRefreshExpiresIn: process.env.JWT_REFRESH_EXPIRES_IN || "7d",
  issuer: process.env.JWT_ISSUER || "user-api", // Match User API issuer
  audience: process.env.JWT_AUDIENCE || "user-api-users", // Match User API audience
});

// Create authentication middleware for AI API
// AI API doesn't need user database operations, just JWT validation
export const authenticateJWT = createAuthMiddleware({
  jwtHelper,

  // AI API doesn't fetch users from database - return null to skip user lookup
  getUserById: async (userId: string) => {
    return null; // AI API doesn't need user database operations
  },

  // Error response handler
  sendErrorResponse,

  // AI API doesn't check user status - always return true
  checkUserActive: (user: any) => {
    return true; // Skip user status checks for AI API
  },

  checkUserLocked: (user: any) => {
    return false; // Skip user lock checks for AI API
  },

  // AI API doesn't extract permissions - return empty array
  extractPermissions: (user: any) => {
    return []; // No permission checks for AI API
  },

  // Extract basic user data from JWT token
  extractUserData: (user: any, decoded: any) => {
    return {
      userId: decoded.userId || decoded.id,
      tenantId: decoded.tenantId,
      tenantName: decoded.tenantName,
      roleName: decoded.roleName || decoded.role,
    };
  },
});
