import {
  createRouteAccessMiddleware,
  sendErrorResponse,
} from "../utils/shared-lib-imports";
import { jwtHelper } from "./auth.config";
import { routeAccessConfig } from "./route-access.config";

/**
 * Global Route Access Middleware Configuration for AI API
 *
 * This middleware automatically handles authentication and authorization
 * for all routes based on the routeAccessConfig.
 *
 * No need to add authenticateJWT or authorizeRoles to individual routes!
 */
export const globalAuthMiddleware = createRouteAccessMiddleware({
  routeAccessMap: routeAccessConfig,
  jwtHelper,
  internalApiKey: process.env.INTERNAL_API_KEY || "your-internal-api-key-here",
  sendErrorResponse,

  // AI API doesn't need user database operations
  getUserById: undefined,
  extractUserRole: undefined,

  // Default access level for routes not in config (PRIVATE = requires auth)
  defaultAccess: undefined, // Will use PRIVATE as default from middleware
});

// Debug middleware to log incoming requests
export const debugMiddleware = (req: any, res: any, next: any) => {
  console.log("=== AI API DEBUG MIDDLEWARE ===");
  console.log("Method:", req.method);
  console.log("Path:", req.path);
  console.log("Route key:", `${req.method.toUpperCase()} ${req.path}`);
  console.log(
    "Route config exists:",
    !!routeAccessConfig[`${req.method.toUpperCase()} ${req.path}`]
  );
  console.log(
    "Route config:",
    routeAccessConfig[`${req.method.toUpperCase()} ${req.path}`]
  );
  console.log("================================");
  next();
};
