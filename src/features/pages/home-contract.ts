// Home v1. Sync client copies with scripts/sync-home-contract.mjs.
export const homeContractVersion = 1;
export const homeRegistry = [
  ["HomeHero", "home-hero"],
  ["HomeShowreel", "home-showreel"],
  ["Statistics", "home-metrics"],
  ["CaseStudies", "home-case-studies"],
  ["HomeClientLogos", "home-client-logos"],
  ["HomeServices", "home-services"],
  ["HomeIndustries", "home-industries"],
  ["HomeTestimonials", "home-testimonials"],
  ["HomeAwards", "home-awards"],
  ["HomeAbout", "home-about"],
  ["HomeWork", "home-work"],
  ["HomeProcess", "home-process"],
  ["HomeFaq", "home-faq"],
  ["HomeBlog", "home-blog"],
  ["CTA", "home-contact"],
] as const;

export type HomeSectionType = (typeof homeRegistry)[number][0];
export const caseStudyLimit = 8;

export const homeCaseStudies = [
  {
    title: "Omneky - AI-Powered Advertising",
    href: "/work/omneky-ai-powered-advertising",
    cover: "/home/case-studies/omnrky-img.png",
    video: "/home/case-studies/omneky-hover.webm",
    description:
      "Studied enterprise users and redesigned the AI ad platform as a streamlined 2.0",
    tags: ["Enterprise AI", "Marketing Tech", "SaaS"],
  },
  {
    title: "PackageX - Redefining Logistics",
    href: "/work/packagex-redefining-logistics",
    cover: "/home/case-studies/packagex-cover.jpg",
    description:
      "Built one design system across every product in a logistics platform",
    tags: ["Logistic Tech", "Enterprise SaaS", "OCR Scanning"],
  },
  {
    title: "Cadnz - Simplifying Digital Lending",
    href: "/work/cadnz-simplifying-digital-lending",
    cover: "/home/case-studies/cadnz-cover.jpg",
    description:
      "Took a digital banking platform from discovery to launch, centralising banking operations",
    tags: ["Fintech", "Banking SaaS", "Enterprise Workflows"],
  },
  {
    title: "CricksLab - Redefining the Cricket Experience",
    href: "/work/crickslab-redefining-the-cricket-experience",
    cover: "/home/case-studies/crickslab-cover.jpg",
    description:
      "Gave scoring, live streaming, tournaments, clubs and association platforms one shared structure, on web and mobile, in two months",
    tags: ["Sports Tech", "SaaS", "Data Heavy Ecosystem"],
  },
] as const;

export function homeCaseStarter() {
  return homeCaseStudies.map((study) => ({
    ...study,
    tags: study.tags.join("\n"),
  }));
}

// Version-zero Home shipped three demo IDs. Never fill an authored selection
// by count, and never pass these demo IDs to the portfolio database.
export function upgradeHomeCases<T extends Record<string, unknown>>(
  props: T,
): T {
  const legacy = ["cs-healthcare", "cs-fintech", "cs-logistics"];
  if (
    props.id !== "home-case-studies" ||
    props.mode !== "manual" ||
    props.heading !== "<h2>Related case studies</h2>" ||
    props.limit !== 3 ||
    !Array.isArray(props.items) ||
    props.items.length !== legacy.length ||
    !props.items.every(
      (item, i) =>
        item &&
        typeof item === "object" &&
        Object.keys(item).length === 1 &&
        item.ref === legacy[i],
    )
  )
    return props;
  return {
    ...props,
    heading: "<h2>Product Design Case Studies,<br/>With the Results</h2>",
    intro:
      props.intro ===
      "<p>Real projects that show how we turn complex requirements into results.</p>"
        ? "<p>Anyone can promise results. Here is what we did and what changed afterwards.</p>"
        : props.intro,
    items: homeCaseStarter(),
    limit: 4,
    viewAllHref:
      props.viewAllHref === "/work" ? "/our-portfolio/" : props.viewAllHref,
  };
}

// Old editor saves contain absolute development asset URLs. Only convert
// known website asset folders, never text, external hosts or arbitrary URLs.
export function homeAssetPaths(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(homeAssetPaths);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, entry]) => {
      if (
        typeof entry === "string" &&
        /^(?:src|image|cover|video|avatar|icon|illustration|trustImage|backgroundImage|clutchLogo|poster|previewVideoUrl|fullVideoUrl|mastheadVideoUrl)$/.test(
          key,
        )
      ) {
        return [
          key,
          entry.replace(
            /^https?:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?(?=\/(?:home|blog|blog-media|wp-content\/uploads)\/)/i,
            "",
          ),
        ];
      }
      return [key, homeAssetPaths(entry)];
    }),
  );
}

export function confirmedServicePath(value: unknown): string {
  return typeof value === "string" &&
    value.length <= 191 &&
    /^\/(?:[a-z0-9]+(?:-[a-z0-9]+)*\/)+$/.test(value)
    ? value
    : "";
}

export function serviceHref(
  value: unknown,
  linked: boolean,
): string | undefined {
  const path = confirmedServicePath(value);
  if (path) return path;
  if (linked || typeof value !== "string" || !/^https:\/\//i.test(value))
    return undefined;
  try {
    const url = new URL(value);
    return url.username || url.password ? undefined : url.href;
  } catch {
    return undefined;
  }
}

// The registry orders starter templates. Authored pages own their order.
export function homeNodes<T extends { type?: string }>(
  nodes: readonly T[],
): T[] {
  return nodes.filter(node => typeof node?.type === "string" && !!node.type);
}

export type HomeMetric = {
  index?: string;
  value: number;
  prefix?: string;
  suffix: string;
  label: string;
};

// Missing fields can inherit starter content. An authored empty list stays empty.
export function homeMetrics(input: unknown): HomeMetric[] | undefined {
  if (input === undefined) return undefined;
  if (!Array.isArray(input)) return [];
  return input.flatMap((row: unknown) => {
    if (!row || typeof row !== "object" || Array.isArray(row)) return [];
    const item = row as Record<string, unknown>;
    const raw = item.value;
    if (typeof raw !== "string" && typeof raw !== "number") return [];
    const match = /^([^\d]*)(\d+(?:\.\d+)?)(.*)$/.exec(String(raw));
    if (!match || !Number.isFinite(Number(match[2]))) return [];
    return [
      {
        index: typeof item.index === "string" ? item.index : undefined,
        prefix: typeof item.prefix === "string" ? item.prefix : match[1],
        value: Number(match[2]),
        suffix: typeof item.suffix === "string" ? item.suffix : match[3],
        label: typeof item.label === "string" ? item.label : "",
      },
    ];
  });
}
// List of Pages, B7:B44. Only exact slug matches get an initial path.
const reviewedPaths = new Set([
  "/a-b-testing-services/",
  "/ai-development-services/",
  "/digital-marketing-services/",
  "/api-development/",
  "/average-order-value-optimisation/",
  "/b2b-website-design/",
  "/back-end-development/",
  "/behaviour-analytics-services/",
  "/cloud-application-development/",
  "/landing-page-design/",
  "/conversion-rate-optimisation/",
  "/custom-website-design/",
  "/dashboard-ui-ux-design/",
  "/design-system/",
  "/digital-branding/",
  "/digital-prototyping/",
  "/form-ux-optimisation/",
  "/front-end-development/",
  "/full-stack-development/",
  "/funnel-optimisation/",
  "/heuristic-analysis/",
  "/interaction-design/",
  "/landing-page-optimisation/",
  "/low-code-no-code-development/",
  "/ml-development-services/",
  "/mobile-app-design/",
  "/product-adoption-optimisation/",
  "/product-redesign-services/",
  "/saas-development/",
  "/saas-website-design/",
  "/search-engine-optimization-seo/",
  "/ui-ux-consulting/",
  "/ui-ux-design/",
  "/usability-testing/",
  "/design-audit/",
  "/ux-optimisation/",
  "/ux-research/",
  "/website-redesign/",
]);

export type CatalogService = {
  id: string;
  title: string;
  slug?: string;
  serviceTypes?: { id: string }[];
};

export function catalogLink(service: CatalogService) {
  const path = "/" + service.slug + "/";
  return {
    serviceId: service.id,
    label: service.title,
    href: reviewedPaths.has(path) ? path : "",
  };
}

type ServiceRow = { label: string; serviceId?: string; href?: string };

export function serviceRows(links: string | ServiceRow[]): ServiceRow[] {
  if (Array.isArray(links)) return links;
  return (links || "").split("\n")
    .map(line => ({ label: line.split("||")[0].trim() }))
    .filter(row => row.label);
}

// Only known shorthand is expanded. Never match by keywords or a partial title.
const serviceAliases = new Map([
  ["design systems", "design system"],
  ["front end", "front end development"],
  ["full stack", "full stack development"],
  ["b2b websites", "b2b website design"],
]);

function serviceName(name: string) {
  return name.normalize("NFKC").toLowerCase().replace(/[-–—\s]+/g, " ").trim();
}

export function matchServiceTabs<T extends {
  links: string | ServiceRow[];
  serviceTypeId?: string;
  excludedServiceIds?: string[];
}>(tabs: T[], services: CatalogService[]) {
  const byName = new Map<string, CatalogService | null>();
  for (const service of services) {
    const key = serviceName(service.title);
    if (key) byName.set(key, byName.has(key) ? null : service);
  }
  let count = 0;
  const matched = tabs.map(tab => {
    if (tab.serviceTypeId) return tab;
    const rows = serviceRows(tab.links);
    const used = new Set([...rows.map(row => row.serviceId), ...(tab.excludedServiceIds ?? [])]);
    const before = count;
    const links = rows.map(row => {
      if (row.serviceId) return row;
      const name = serviceName(row.label);
      const service = byName.get(byName.has(name) ? name : serviceAliases.get(name) ?? "");
      if (!service || used.has(service.id)) return row;
      const link = catalogLink(service);
      if (!link.href) return row;
      used.add(service.id);
      count++;
      return link;
    });
    return count === before ? tab : { ...tab, links };
  });
  return { tabs: matched, count };
}

export function servicePageHref(id: unknown, path: unknown) {
  return typeof id === "string" && id && typeof path === "string" && reviewedPaths.has(path)
    ? path : undefined;
}

// Keep explicit order. Only the published service determines its destination.
export function serviceTypeLinks(
  typeId: string,
  catalog: CatalogService[],
  saved: unknown,
  excluded: unknown,
) {
  const hidden = new Set(Array.isArray(excluded) ? excluded : []);
  const members = new Map(catalog.filter(service =>
    !hidden.has(service.id) && service.serviceTypes?.some(type => type.id === typeId)
  ).map(service => [service.id, service]));
  const links: ReturnType<typeof catalogLink>[] = [];
  if (Array.isArray(saved)) {
    for (const row of saved) {
      const service = members.get(row?.serviceId);
      if (!service) continue;
      members.delete(service.id);
      links.push(catalogLink(service));
    }
  }
  return links.concat([...members.values()].map(catalogLink));
}

export const homeWorkIntro = "Choose a project with a defined scope, a dedicated team or an ongoing partnership as your product grows.";
export const homeProcessIntro = "We start with research, prototype and test the design, then build, launch and refine your product.";
export const homeTrustCopy = "Over 200 businesses worldwide have trusted us to design and build more than 500 digital products.";
export const homeAwards = [
  { label: "Most Reviewed Product Branding Company", image: "/home/awards/branding.png" },
  { label: "Top User Experience Company", image: "/home/awards/ux.png" },
  { label: "Top Firm 2025", image: "/home/awards/top-firm.png" },
  { label: "Top Product Design Company", image: "/home/awards/product-design.png" },
  { label: "Top Computer Aided Design Company", image: "/home/awards/cad.png" },
  { label: "Listed on Toptal", image: "/home/awards/toptal.png" },
  { label: "Independent profile on Contra", image: "/home/awards/contra.png" },
  { label: "Certified Webflow Partner", image: "/home/awards/webflow.png" },
  { label: "Reviews on Google", image: "/home/awards/google.png" },
  { label: "Client reviews on Clutch", image: "/home/awards/clutch.png" },
];

type FooterLink = { label: string; href: string; icon: string };

const socialLinks: readonly FooterLink[] = [
  { label: "LinkedIn", href: "https://www.linkedin.com/company/thefinch-design-studio/", icon: "/footer/linkedin.svg" },
  { label: "Behance", href: "https://www.behance.net/rrbthe1", icon: "/footer/behance.svg" },
  { label: "Instagram", href: "https://www.instagram.com/thefinchdesign/", icon: "/footer/instagram.svg" },
  { label: "LinkedIn company page", href: "https://www.linkedin.com/company/thefinch-design-studio/", icon: "/footer/linkedin.svg" },
];

const aiLinks: readonly FooterLink[] = [
  { label: "ChatGPT", href: "https://chatgpt.com/", icon: "/footer/chatgpt.svg" },
  { label: "Claude", href: "https://claude.ai/", icon: "/footer/claude.svg" },
  { label: "Gemini", href: "https://gemini.google.com/", icon: "/footer/gemini.png" },
  { label: "Perplexity", href: "https://www.perplexity.ai/", icon: "/footer/perplexity.svg" },
];


export const siteDefaults = {
  navigation: ["Services","Industries","Hire Us","Work","About"].map(label => ({label,href:"#"})),
  menuLinks: [] as {parent:string;group:string;label:string;href:string}[],
  consultationLabel:"Free consultation", consultationHref:"/contact-us/", firstPhoto:"/home/consultation-1.png", secondPhoto:"/home/consultation-2.png",
  whatsappHref:"https://wa.me/917777997049", whatsappLogo:"/home/whatsapp.svg", whatsappLabel:"Contact TheFinch on WhatsApp",
  headerLogo:"/logo.svg", inquiryLabel:"Inquire Now", inquiryHref:"/contact-us/",
  studioTitle:"Studio", address:"E-206A, Ganesh Glory 11,\nJagatpur Rd, nr. BSNL Office,\nJagatpur, Ahmedabad,\nGujarat 382470.",
  emailTitle:"Email", phoneTitle:"Contact",
  emails:[{label:"Inquiry for sales",value:"sales@thefinch.design",href:"mailto:sales@thefinch.design"},{label:"Inquiry for Hiring",value:"hr@thefinch.design",href:"mailto:hr@thefinch.design"}],
  phones:[{label:"Inquiry for sales",value:"+91 77779 97049",href:"tel:+917777997049"},{label:"Inquiry for Hiring",value:"+91 70163 91962",href:"tel:+917016391962"}],
  socialTitle:"Follow Us",aiTitle:"Get to Know Us Through AI",socialLinks,aiLinks,
  reviewLogo:"/footer/clutch.svg",reviewLabel:"See all reviews",reviewHref:"https://clutch.co/profile/thefinch-design",
  footerLogo:"/footer/logo.svg",copyright:"TheFinch.design. All Rights Reserved.",
  legalLinks:[{label:"Terms & Conditions",href:"/terms-of-use/"},{label:"Privacy Policy",href:"/privacy-policy/"}],backLabel:"Back to Top"
};
export type SiteSettings = typeof siteDefaults;

// Home headings and descriptions render as text. Preserve authored line breaks.
export function homeCopy(raw: unknown): string {
  if (typeof raw !== "string") return "";
  return raw.replace(/<br\s*\/?>|<\/p>\s*<p[^>]*>/gi,"\n").replace(/<[^>]*>/g,"")
    .replace(/&nbsp;/gi," ").replace(/&lt;/gi,"<").replace(/&gt;/gi,">")
    .replace(/&quot;/gi,'"').replace(/&#39;/g,"\u0027").replace(/&amp;/gi,"&");
}

export function reviewMedia(item: { type?: string; image?: string; video?: string; src?: string }) {
  return (item.type === "video" ? item.video : item.image) || item.src || "";
}
