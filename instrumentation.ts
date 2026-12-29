import type { Instrumentation } from "next";

/**
 * Server errors Next.js catches (pages, API routes, server actions) are recorded in app_errors, so the owner
 * hears about new ones on WhatsApp (lib/owner-alerts-server.ts). Node.js only: the edge proxy is skipped.
 */
export const onRequestError: Instrumentation.onRequestError = async (err, request, context) => {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { recordAppError } = await import("@/lib/app-errors-server");
  await recordAppError(err, { source: context.routeType, route: context.routePath, path: request.path, method: request.method });
};
