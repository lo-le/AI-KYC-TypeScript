import type { CaseState } from "../types";
import type { EvidencePayload } from "../types";
import {
  companiesHouse,
  fcaConfigured,
  fcaFirm,
  fcaSearchFirm,
  formatChAddress,
  gdeltAdverseMedia,
  screenSanctions,
} from "./connectors";

/**
 * Evidence generators, one per manifest evidence source type. Each returns an
 * evidence payload, or null when the data genuinely isn't available (e.g. the
 * client hasn't submitted the portal intake, or a connector is unconfigured).
 * Omitted evidence is never replaced with a fabricated finding — the manifest
 * clamp downstream stops the model from marking the criterion satisfied.
 */

type Generator = (kase: CaseState) => Promise<EvidencePayload | null>;

/** Evidence types no client can supply — they come from paid vendor categories.
 *  Missing evidence of these types routes to human review, not back to the client. */
export const VENDOR_ONLY_EVIDENCE = new Set(["pep_screening"]);

const chLink = (companyNumber: string, suffix = "") =>
  `https://find-and-update.company-information.service.gov.uk/company/${companyNumber}${suffix}`;

const clientSubmission: Generator = async (kase) => {
  const submission = kase.client_submission;
  if (!submission) return null;
  return {
    source_type: "client_submission",
    source_name: "Client onboarding portal",
    source_url: "",
    title: "Client intake submission",
    summary:
      `Client contact ${submission.contact_name ?? "unknown"} (${submission.contact_role ?? "unknown role"}) ` +
      `submitted onboarding details for ${kase.company_name}: use case '${submission.use_case ?? kase.use_case}', ` +
      `monthly volume ${submission.monthly_volume || "not provided"}, monthly value ${submission.monthly_value || "not provided"}, ` +
      `customer countries ${submission.customer_countries || "not provided"}, nominated account ${submission.nominated_account || "not provided"}, ` +
      `consent given: ${Boolean(submission.consent)}.`,
    raw_payload: submission,
  };
};

const companiesHouseProfile: Generator = async (kase) => {
  const data = await companiesHouse.profile(kase.company_number);
  const sicCodes = (data.sic_codes ?? []).join(", ") || "none listed";
  return {
    source_type: "companies_house_profile",
    source_name: "Companies House",
    source_url: chLink((data.company_number as string) ?? kase.company_number),
    title: `Companies House profile for ${data.company_name ?? kase.company_name}`,
    summary:
      `Companies House confirms ${data.company_name} (company number ${data.company_number}) has status ` +
      `'${data.company_status}', type '${data.type}', incorporated on ${data.date_of_creation ?? "an unknown date"}, ` +
      `registered office ${formatChAddress(data.registered_office_address)}, SIC codes: ${sicCodes}.`,
    raw_payload: data,
  };
};

const filingHistory: Generator = async (kase) => {
  const profile = await companiesHouse.profile(kase.company_number);
  const history = await companiesHouse.filingHistory(kase.company_number);
  const items = history.items ?? [];
  const recent =
    items
      .slice(0, 5)
      .map((item) => `${item.date}: ${item.description ?? item.type}`)
      .join("; ") || "no filings on record";
  const accountsOverdue = Boolean((profile.accounts as Record<string, unknown> | undefined)?.overdue);
  const confirmationOverdue = Boolean((profile.confirmation_statement as Record<string, unknown> | undefined)?.overdue);
  return {
    source_type: "filing_history",
    source_name: "Companies House",
    source_url: chLink(kase.company_number, "/filing-history"),
    title: `Filing history for ${profile.company_name ?? kase.company_name}`,
    summary:
      `Companies House filing history: accounts overdue = ${accountsOverdue}, confirmation statement overdue = ` +
      `${confirmationOverdue}. Recent filings: ${recent}.`,
    raw_payload: {
      accounts_overdue: accountsOverdue,
      confirmation_statement_overdue: confirmationOverdue,
      recent_items: items.slice(0, 10),
    },
  };
};

const pscRegister: Generator = async (kase) => {
  const data = await companiesHouse.personsWithSignificantControl(kase.company_number);
  const items = data.items ?? [];
  const descriptions = items
    .map(
      (item) =>
        `${item.name ?? "unnamed"} (${((item.natures_of_control as string[]) ?? []).join(", ") || "nature of control not specified"})`
    )
    .join("; ");
  return {
    source_type: "psc_register",
    source_name: "Companies House",
    source_url: chLink(kase.company_number, "/persons-with-significant-control"),
    title: `Persons with significant control for ${kase.company_name}`,
    summary: items.length
      ? `Companies House PSC register lists: ${descriptions}.`
      : "Companies House PSC register lists no active persons with significant control (company may be exempt or use a different control regime).",
    raw_payload: { items },
  };
};

const officersRegister: Generator = async (kase) => {
  const data = await companiesHouse.officers(kase.company_number);
  const items = (data.items ?? []).filter((item) => !item.resigned_on);
  const descriptions = items.map((item) => `${item.name ?? "unnamed"} (${item.officer_role ?? "role unknown"})`).join("; ");
  return {
    source_type: "officers_register",
    source_name: "Companies House",
    source_url: chLink(kase.company_number, "/officers"),
    title: `Current officers for ${kase.company_name}`,
    summary: items.length
      ? `Companies House lists ${items.length} active officer(s): ${descriptions}.`
      : "Companies House lists no active officers on record.",
    raw_payload: { active_officers: items },
  };
};

const productPolicy: Generator = async (kase) => ({
  source_type: "product_policy",
  source_name: "Barclays safeguarding account product policy (internal reference)",
  source_url: "",
  title: "Safeguarding cash deposit account policy",
  summary:
    `Barclays internal product policy reference for ${kase.service_requested} limits the relationship to a cash ` +
    `deposit safeguarding account for regulated client funds.`,
  raw_payload: { data_source: "barclays_internal_policy_reference", service_requested: kase.service_requested },
});

const fcaRegister: Generator = async (kase) => {
  if (!fcaConfigured()) return null; // unconfigured connector: omit, never fabricate
  const firms = await fcaSearchFirm(kase.company_name);
  if (!firms.length) {
    return {
      source_type: "fca_register",
      source_name: "FCA Financial Services Register",
      source_url: "https://register.fca.org.uk/",
      title: `FCA register search for ${kase.company_name}`,
      summary:
        `FCA Financial Services Register search returned no firm matching '${kase.company_name}'. This is a genuine ` +
        `no-match result from the live register, which may indicate the firm is not FCA authorised/registered under this exact name.`,
      raw_payload: { query: kase.company_name, results: [] },
    };
  }
  const rank = (firm: Record<string, unknown>) => {
    const status = String(firm.Status ?? "").toLowerCase();
    if (status.includes("authorised") || status === "registered") return 0;
    if (status.includes("appointed representative")) return 2;
    return 1;
  };
  const top = [...firms].sort((a, b) => rank(a) - rank(b))[0];
  const frn = String(top["Reference Number"] ?? top.FRN ?? "").trim();
  const detail = frn ? await fcaFirm(frn) : null;
  const status = (detail?.Status as string) ?? (top.Status as string) ?? "unknown";
  return {
    source_type: "fca_register",
    source_name: "FCA Financial Services Register",
    source_url: frn ? `https://register.fca.org.uk/s/firm?id=${frn}` : "https://register.fca.org.uk/",
    title: `FCA register record for ${top.Name ?? kase.company_name}`,
    summary:
      `FCA Financial Services Register lists '${top.Name}' with firm reference number ${frn || "unknown"} and status ` +
      `'${status}'. ${firms.length} result(s) matched the search for '${kase.company_name}'.`,
    raw_payload: { search_top_result: top, firm_detail: detail, total_matches: firms.length },
  };
};

// No free public PEP/RCA source exists (paid-vendor category: World-Check,
// ComplyAdvantage, Dow Jones). Omitted; VENDOR_ONLY_EVIDENCE routes the
// criterion to human review.
const pepScreening: Generator = async () => null;

const safeguardingDisclosure: Generator = async (kase) => {
  const submission = kase.client_submission;
  if (!submission) return null;
  return {
    source_type: "safeguarding_disclosure",
    source_name: "Client-submitted / public safeguarding disclosure",
    source_url: "",
    title: "Safeguarding arrangement disclosure",
    summary: `Client-declared use case states customer funds are safeguarded as cash deposits: '${submission.use_case ?? kase.use_case}'.`,
    raw_payload: { use_case: submission.use_case ?? kase.use_case },
  };
};

const sanctionsScreening: Generator = async (kase) => {
  const names: string[] = [kase.company_name];
  const officers = (await companiesHouse.officers(kase.company_number)).items ?? [];
  names.push(...officers.filter((o) => !o.resigned_on).map((o) => String(o.name ?? "")));
  const pscs = (await companiesHouse.personsWithSignificantControl(kase.company_number)).items ?? [];
  names.push(...pscs.map((p) => String(p.name ?? "")));
  const unique = [...new Set(names.filter(Boolean))];

  const result = await screenSanctions(unique);
  const summary = result.matches.length
    ? `UK Sanctions List screening (report date ${result.report_date}) found POTENTIAL MATCHES requiring investigation: ` +
      result.matches.map((m) => `${m.name} (${m.match_type})`).join("; ") +
      `. ${unique.length} name(s) were screened (entity, active officers, PSCs).`
    : `UK Sanctions List screening (report date ${result.report_date}) found no match for any of the ${unique.length} ` +
      `screened name(s): the entity, its active Companies House officers, and PSCs. Name-based screening against the ` +
      `official FCDO consolidated designation list only; it does not cover ownership-and-control sanctions exposure.`;

  return {
    source_type: "sanctions_screening",
    source_name: "UK Sanctions List (FCDO)",
    source_url: result.list_source,
    title: `UK Sanctions List screening for ${kase.company_name} and connected parties`,
    summary,
    raw_payload: result,
  };
};

const adverseMedia: Generator = async (kase) => {
  const result = await gdeltAdverseMedia(kase.company_name);
  if (!result) return null; // search unavailable: omit, never fabricate a negative finding
  const { query, articles } = result;
  const summary = articles.length
    ? `GDELT global news search for '${kase.company_name}' with financial-crime risk terms returned ${articles.length} ` +
      `article(s) in the last 24 months requiring relevance triage: ` +
      articles
        .slice(0, 8)
        .map((a) => `${a.domain ?? "unknown"}: ${(a.title ?? "untitled").slice(0, 80)}`)
        .join("; ") +
      `.`
    : `GDELT global news search for '${kase.company_name}' combined with financial-crime risk terms (fine, fraud, ` +
      `laundering, sanctions, investigation, penalty, breach) returned no articles in the last 24 months. This is a ` +
      `genuine zero-hit search result, not a clean bill of health; coverage is limited to GDELT-indexed news sources.`;
  return {
    source_type: "adverse_media",
    source_name: "GDELT global news index",
    source_url: "https://api.gdeltproject.org/api/v2/doc/doc",
    title: `Adverse media search for ${kase.company_name}`,
    summary,
    raw_payload: { query, article_count: articles.length, articles: articles.slice(0, 15) },
  };
};

export const SOURCE_GENERATORS: Record<string, Generator> = {
  client_submission: clientSubmission,
  companies_house_profile: companiesHouseProfile,
  filing_history: filingHistory,
  psc_register: pscRegister,
  officers_register: officersRegister,
  product_policy: productPolicy,
  sanctions_screening: sanctionsScreening,
  adverse_media: adverseMedia,
  fca_register: fcaRegister,
  pep_screening: pepScreening,
  safeguarding_disclosure: safeguardingDisclosure,
};
