import {
  RouteAccessLevel,
  RouteAccessMap,
  routeKey,
} from "../utils/shared-lib-imports";
import { ROUTES } from "../utils/constants/routes";

/**
 * Route Access Configuration for AI API
 *
 * This configuration defines access levels for AI API routes.
 * The global route access middleware will automatically handle authentication
 * based on these settings.
 *
 * Access Levels:
 * - PUBLIC: No authentication required
 * - PRIVATE: Authentication required (any logged-in user)
 * - INTERNAL: Internal microservice API key required
 */
export const routeAccessConfig: RouteAccessMap = {
  // ============================================
  // HEALTH CHECK ROUTES (PUBLIC)
  // ============================================
  [routeKey("GET", "/health")]: {
    level: RouteAccessLevel.PUBLIC,
    active: true,
  },

  [routeKey("GET", "/debug")]: {
    level: RouteAccessLevel.PUBLIC,
    active: true,
  },

  [routeKey("GET", `${ROUTES.BASE}${ROUTES.HEALTH.BASE}`)]: {
    level: RouteAccessLevel.PUBLIC,
    active: true,
  },

  // ============================================
  // INTERNAL API ROUTES
  // ============================================
  [routeKey(
    "GET",
    `${ROUTES.INTERNAL}${ROUTES.INTERNAL_ROUTES.SUBROUTES.HEALTH}`
  )]: {
    level: RouteAccessLevel.INTERNAL,
    active: true,
  },

  // ============================================
  // AI QUESTION GENERATION ROUTES
  // ============================================
  // Smart question generation (temporarily public for testing)
  [routeKey(
    "POST",
    `${ROUTES.BASE}${ROUTES.QUESTIONS.BASE}${ROUTES.QUESTIONS.SUBROUTES.SMART_STREAM_GENERATE}`
  )]: {
    level: RouteAccessLevel.PRIVATE,
    active: true,
  },

  // Vector store statistics (requires authentication)
  [routeKey(
    "GET",
    `${ROUTES.BASE}${ROUTES.QUESTIONS.BASE}${ROUTES.QUESTIONS.SUBROUTES.VECTORSTORE_STATS}`
  )]: {
    level: RouteAccessLevel.PRIVATE,
    active: true,
  },

  // Cleanup file embeddings (requires authentication)
  [routeKey(
    "DELETE",
    `${ROUTES.BASE}${ROUTES.QUESTIONS.BASE}${ROUTES.QUESTIONS.SUBROUTES.VECTORSTORE_CLEANUP}`
  )]: {
    level: RouteAccessLevel.PRIVATE,
    active: true,
  },
};
