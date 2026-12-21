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

  async getStorePolicy({ policyType, query = "" } = {}) {
    const policies = await this.loadPolicies();
    const requested = POLICY_ALIASES[normalize(policyType)] || normalize(policyType) || inferPolicyType(query);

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
