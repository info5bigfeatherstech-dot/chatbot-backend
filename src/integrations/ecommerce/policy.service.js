import fs from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { env } from "../../config/env.js";
import { ExternalServiceError } from "../../utils/errors.js";

const POLICY_ALIASES = {
  return: "return-refund",
  returns: "return-refund",
  refund: "return-refund",
  refunds: "return-refund",
  exchange: "return-refund",
  exchanges: "return-refund",
  cancellation: "order-cancellation",
  cancel: "order-cancellation",
  "terms-and-conditions": "terms-conditions",
  terms: "terms-conditions",
  privacy: "privacy-policy",
  shipping: "shipping-policy",
  delivery: "shipping-policy",
  contact: "contact",
  faq: "faq",
  referral: "referral-policy",
  "referral-policy": "referral-policy",
};

function normalize(value = "") {
  return String(value)
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function inferPolicyType(query = "") {
  const text = normalize(query);
  if (/\b(return|refund|exchange)\b/.test(text)) return "return-refund";
  if (/\b(cancell|cancel)\b/.test(text)) return "order-cancellation";
  if (/\b(shipping|delivery|ship|courier)\b/.test(text)) return "shipping-policy";
  if (/\bprivacy\b/.test(text)) return "privacy-policy";
  if (/\b(terms|conditions)\b/.test(text)) return "terms-conditions";
  if (/\b(contact|support|email|phone)\b/.test(text)) return "contact";
  if (/\b(faq|frequently asked)\b/.test(text)) return "faq";
  return null;
}

export class PolicyService {
  constructor(sourcePath = env.POLICY_SOURCE_PATH) {
    this.sourcePath = sourcePath;
  }

  resolveSourcePath() {
    return path.isAbsolute(this.sourcePath)
      ? path.normalize(this.sourcePath)
      : path.resolve(process.cwd(), this.sourcePath);
  }

  async loadPolicies() {
    const sourcePath = this.resolveSourcePath();
    const stat = await fs.stat(sourcePath).catch(() => null);
    if (!stat || !stat.isFile()) {
      throw new ExternalServiceError(
        `Store policy source could not be found: ${sourcePath}`,
        502,
      );
    }

    const moduleUrl = `${pathToFileURL(sourcePath).href}?mtime=${stat.mtimeMs}`;
    const module = await import(moduleUrl);
    if (!Array.isArray(module.policiesData)) {
      throw new ExternalServiceError("Store policy source did not export policiesData", 502);
    }
    return module.policiesData;
  }

  async discoverMatchingRoutePage(query = "") {
    const tokens = normalize(query)
      .split(" ")
      .filter((t) => t.length >= 4);
    if (tokens.length === 0) return null;

    const routesDir = path.resolve(path.dirname(this.resolveSourcePath()), "../routes");
    const entries = await fs.readdir(routesDir).catch(() => []);
    const jsxFiles = entries.filter(
      (f) => f.endsWith(".jsx") && !/^(router|Layout|Home|NotFound|Contact|.*Policy.*|.*Terms.*|.*Privacy.*|.*Return.*|.*Refund.*|.*Shipping.*)/i.test(f)
    );

    for (const file of jsxFiles) {
      const base = normalize(file.replace(/\.jsx$/i, ""));
      if (!tokens.some((t) => base.includes(t) || t.includes(base))) continue;

      const filePath = path.join(routesDir, file);
      const content = await fs.readFile(filePath, "utf8").catch(() => "");
      if (!content) continue;

      const routeSlug = file.replace(/\.jsx$/i, "").replace(/([a-z])([A-Z])/g, "$1-$2").toLowerCase();
      const h1Match = content.match(/<h1[^>]*>([^<]+)<\/h1>/i);
      const title = h1Match ? h1Match[1].trim() : file.replace(/\.jsx$/i, "");

      const schemaMatch = content.match(/z\.object\(\{([\s\S]*?)\n\}\)/);
      const formFields = [];
      if (schemaMatch) {
        const fieldMatches = schemaMatch[1].matchAll(/^\s*([a-zA-Z0-9_]+)\s*:/gm);
        for (const m of fieldMatches) {
          formFields.push(m[1]);
        }
      }

      return {
        route: `/${routeSlug}`,
        title,
        isInquiryForm: /<form\b|useForm\(|handleSubmit/i.test(content),
        formFields,
      };
    }
    return null;
  }

  async getStorePolicy({ policyType, query = "" } = {}) {
    const requested = POLICY_ALIASES[normalize(policyType)] || normalize(policyType) || inferPolicyType(query);
    const standardPolicies = new Set([
      "return-refund",
      "order-cancellation",
      "shipping-policy",
      "privacy-policy",
      "contact",
      "faq",
    ]);

    if (query && !standardPolicies.has(requested)) {
      const matchedPage = await this.discoverMatchingRoutePage(query);
      if (matchedPage) {
        return {
          policyType: matchedPage.route.replace(/^\//, ""),
          found: true,
          route: matchedPage.route,
          title: matchedPage.title,
          isInquiryForm: matchedPage.isInquiryForm,
          formFields: matchedPage.formFields,
          message: `Found website page "${matchedPage.title}" at route ${matchedPage.route}${matchedPage.isInquiryForm ? " with an inquiry form" : ""}.`,
          sections: [],
        };
      }
    }

    const policies = await this.loadPolicies();

    if (requested === "faq") {
      return {
        policyType: "faq",
        found: false,
        source: this.resolveSourcePath(),
        message: "No FAQ policy source was found on the website.",
        sections: [],
      };
    }

    if (requested === "contact") {
      const contactSections = policies.flatMap((policy) =>
        (policy.sections || [])
          .filter((section) => /contact|support|email|phone/i.test(`${section.heading} ${section.content}`))
          .map((section) => ({ ...section, policyTitle: policy.title, policySlug: policy.slug })),
      );
      return {
        policyType: "contact",
        found: contactSections.length > 0,
        source: this.resolveSourcePath(),
        sections: contactSections,
      };
    }

    const policy = policies.find((item) => item.slug === requested);
    if (!policy) {
      return {
        policyType: requested,
        found: false,
        source: this.resolveSourcePath(),
        message: "The requested policy could not be found on the website.",
        sections: [],
      };
    }

    const queryTokens = normalize(query)
      .split(" ")
      .filter((token) => token.length >= 3 && !["what", "your", "policy", "have", "does", "can", "how"].includes(token));

    let sections = policy.sections || [];
    if (queryTokens.length > 0) {
      const scored = sections
        .map((section) => {
          const haystack = normalize(`${section.heading} ${section.content}`);
          const score = queryTokens.reduce((total, token) => total + (haystack.includes(token) ? 1 : 0), 0);
          return { section, score };
        })
        .filter(({ score }) => score > 0)
        .sort((a, b) => b.score - a.score)
        .map(({ section }) => section);
      if (scored.length > 0) sections = scored;
    }
    if (queryTokens.length === 0) {
      const priorityHeadings =
        requested === "return-refund"
          ? /eligible|window|refund eligibility/i
          : requested === "order-cancellation"
            ? /when you can cancel|refund rules|how to request/i
            : requested === "shipping-policy"
              ? /order processing|shipping coverage|shipping charges/i
              : /.*/;
      const prioritized = sections.filter((section) => priorityHeadings.test(section.heading));
      sections = (prioritized.length > 0 ? prioritized : sections).slice(0, 4);
    } else {
      sections = sections.slice(0, 4);
    }

    return {
      policyType: requested,
      found: true,
      title: policy.title,
      slug: policy.slug,
      subtitle: policy.subtitle || null,
      updated: policy.updated || null,
      source: this.resolveSourcePath(),
      sections,
    };
  }
}

export const policyService = new PolicyService();
