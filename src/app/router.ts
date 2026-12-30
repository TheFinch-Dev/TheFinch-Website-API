import type { IncomingMessage } from "node:http";
import { servicesRoute } from "../features/services/route.ts";
import { blogRoute } from "../features/blog-posts/route.ts";
import { pagesRoute } from "../features/pages/route.ts";
import { formsRoute } from "../features/forms/route.ts";

export type FeatureRouteResult = { status: number; body: unknown };

export async function routeFeature(request: IncomingMessage, url: URL, userId: string): Promise<FeatureRouteResult | null> {
  if (url.pathname === "/v1/services" || url.pathname.startsWith("/v1/services/")) return servicesRoute(request, url, userId);
  if (url.pathname === "/v1/blog" || url.pathname.startsWith("/v1/blog/")) return blogRoute(request, url, userId);
  if (url.pathname === "/v1/pages" || url.pathname.startsWith("/v1/pages/")) return pagesRoute(request, url, userId);
  if (url.pathname === "/v1/forms" || url.pathname.startsWith("/v1/forms/")) return formsRoute(request, url, userId);
  return null;
}
