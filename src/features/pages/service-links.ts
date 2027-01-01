import type { PageContent } from "../blog-posts/blog-validation.ts";
import {
  catalogLink,
  serviceTypeLinks,
  type CatalogService,
} from "./home-contract.ts";

export type ServiceCard = CatalogService;
type JsonObject = Record<string, unknown>;
function object(value: unknown): value is JsonObject {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

// Only the service ID is authoritative. Preserve legacy captions as plain text.
function mapLinks(
  content: PageContent,
  project: (id: string) => JsonObject | null,
  projectType?: (tab: JsonObject, id: string) => JsonObject,
) {
  const puck = content.puck;
  if (!object(puck) || !Array.isArray(puck.content)) return content;
  const nodes = puck.content.map((node) => {
    if (
      !object(node) ||
      node.type !== "HomeServices" ||
      !object(node.props) ||
      !Array.isArray(node.props.tabs)
    )
      return node;
    const tabs = node.props.tabs.map((tab) => {
      if (!object(tab)) return tab;
      if (
        projectType &&
        typeof tab.serviceTypeId === "string" &&
        /^[a-zA-Z0-9_-]{1,64}$/.test(tab.serviceTypeId)
      )
        return projectType(tab, tab.serviceTypeId);
      if (typeof tab.links === "string") {
        return {
          ...tab,
          links: tab.links
            .split("\n")
            .map((line) => line.split("||")[0].trim())
            .filter(Boolean)
            .join("\n"),
        };
      }
      if (!Array.isArray(tab.links)) return tab;
      const seen = new Set<string>();
      const links: JsonObject[] = [];
      for (const link of tab.links) {
        if (!object(link)) continue;
        if (!("serviceId" in link)) {
          if (typeof link.label === "string") links.push({ label: link.label });
          continue;
        }
        const id = link.serviceId;
        if (
          typeof id !== "string" ||
          !/^[a-zA-Z0-9_-]{1,64}$/.test(id) ||
          seen.has(id)
        )
          continue;
        seen.add(id);
        const card = project(id);
        if (card) links.push(card);
      }
      return { ...tab, links };
    });
    return { ...node, props: { ...node.props, tabs } };
  });
  return {
    ...content,
    puck: { ...puck, content: nodes } as PageContent["puck"],
  };
}

export function serviceSnapshot(content: PageContent) {
  return mapLinks(content, (serviceId) => ({ serviceId }));
}

export async function resolveServiceLinks(
  content: PageContent,
  load: (ids: string[], types: string[]) => Promise<ServiceCard[]>,
  draft = false,
) {
  const ids = new Set<string>();
  const types = new Set<string>();
  const snapshot = mapLinks(
    content,
    (serviceId) => {
      ids.add(serviceId);
      return { serviceId };
    },
    (tab, type) => {
      types.add(type);
      return tab;
    },
  );
  if (!types.size && !ids.size) return snapshot;
  const services = await load([...ids], [...types]);
  const records = new Map(services.map((row) => [row.id, catalogLink(row)]));
  return mapLinks(
    content,
    (serviceId) =>
      records.get(serviceId) ??
      (draft ? { serviceId, label: "Unavailable service", href: "" } : null),
    (tab, type) => ({
      ...tab,
      links: serviceTypeLinks(
        type,
        services,
        tab.links,
        tab.excludedServiceIds,
      ),
    }),
  );
}
