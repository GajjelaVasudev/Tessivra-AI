import type { ClaimDetailRecord } from "../db/extraction-repository.js";
import type { EvidenceSnapshot } from "../db/schema.js";

const NUMBER_WORDS: Record<string, number> = {
  zero: 0,
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
  thirteen: 13,
  fourteen: 14,
  fifteen: 15,
  sixteen: 16,
  seventeen: 17,
  eighteen: 18,
  nineteen: 19,
  twenty: 20,
  thirty: 30,
  forty: 40,
  fortyfive: 45,
  fifty: 50,
  sixty: 60,
  seventy: 70,
  eighty: 80,
  ninety: 90,
};

const TENS_WORDS: Record<string, number> = {
  twenty: 20,
  thirty: 30,
  forty: 40,
  fifty: 50,
  sixty: 60,
  seventy: 70,
  eighty: 80,
  ninety: 90,
};

const ONES_WORDS: Record<string, number> = {
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
};

const STOP_WORDS = new Set([
  "the",
  "a",
  "an",
  "and",
  "or",
  "of",
  "to",
  "in",
  "for",
  "on",
  "with",
  "by",
  "from",
  "within",
  "under",
  "over",
  "during",
  "after",
  "before",
  "may",
  "can",
  "must",
  "shall",
  "should",
  "are",
  "is",
  "be",
  "being",
  "been",
  "their",
  "this",
  "that",
  "all",
  "any",
  "each",
  "when",
  "where",
  "if",
  "unless",
  "only",
  "except",
  "day",
  "days",
  "calendar",
  "business",
  "working",
  "hours",
  "hour",
  "week",
  "weeks",
  "month",
  "months",
  "policy",
  "rule",
  "rules",
  "procedure",
  "document",
  "section",
  "team",
  "staff",
  "allowed",
  "permitted",
  "eligible",
  "request",
  "submit",
  "required",
  "specifies",
  "window",
  "deadline",
  "defines",
  "requires",
  "assigns",
  "receiving",
  "received",
  "item",
  "purchase",
]);

const CONCEPT_SYNONYMS: Record<string, string> = {
  refund: "refund",
  refunds: "refund",
  return: "refund",
  returns: "refund",
  reimburse: "refund",
  reimbursement: "refund",
  receipt: "proof_of_purchase",
  receipts: "proof_of_purchase",
  invoice: "proof_of_purchase",
  digital: "digital_goods",
  downloadable: "digital_goods",
  software: "digital_goods",
  license: "digital_goods",
  shipping: "shipping",
  delivery: "shipping",
  expense: "expense_report",
  expenses: "expense_report",
  password: "password_security",
  credentials: "password_security",
  escalation: "escalation",
  escalate: "escalation",
  onboarding: "onboarding",
  training: "training",
  faq: "faq",
  warranty: "warranty",
  subscription: "subscription",
  cancellation: "cancellation",
  cancel: "cancellation",
};

const TEAM_PATTERNS: Array<{ pattern: RegExp; label: string }> = [
  { pattern: /\bcustomer support(?:\s+team)?\b/i, label: "Customer Support" },
  { pattern: /\bsupport(?:\s+team|\s+agents?)\b/i, label: "Support Team" },
  { pattern: /\bbilling(?:\s+team|\s+operations)?\b/i, label: "Billing Operations" },
  { pattern: /\bfinance(?:\s+team|\s+department)?\b/i, label: "Finance" },
  { pattern: /\btraining(?:\s+team)?\b/i, label: "Training" },
  { pattern: /\boperations(?:\s+team)?\b/i, label: "Operations" },
  { pattern: /\blegal(?:\s+team|\s+department)?\b/i, label: "Legal" },
  { pattern: /\bhuman resources|\bhr(?:\s+team)?\b/i, label: "Human Resources" },
  { pattern: /\bengineering(?:\s+team)?\b/i, label: "Engineering" },
  { pattern: /\baccount management\b/i, label: "Account Management" },
];

const PROCESS_PATTERNS: Array<{ pattern: RegExp; label: string }> = [
  { pattern: /\brefund processing\b|\bprocess(?:ing)? refunds?\b/i, label: "Refund Processing" },
  {
    pattern: /\border verification\b|\bverify(?:ing)? (?:the )?(?:order|receipt)\b/i,
    label: "Receipt & Order Verification",
  },
  { pattern: /\bescalat(?:e|ion)\b/i, label: "Support Escalation" },
  { pattern: /\bonboarding\b/i, label: "Employee Onboarding" },
  { pattern: /\bbilling reconciliation\b/i, label: "Billing Reconciliation" },
];

export interface DurationSignal {
  raw: string;
  amount: number;
  unit: "days" | "hours" | "weeks" | "months";
  qualifier: "calendar" | "business" | "working" | null;
  normalizedDays: number;
  formattedValue: string;
}

export interface NumericSignal {
  raw: string;
  amount: number;
  unit: string;
}

export type ObligationModality = "mandatory" | "prohibited" | "permissive" | "informational";

export interface StructuredRuleSignals {
  durations: DurationSignal[];
  numerics: NumericSignal[];
  modality: ObligationModality;
  domainTokens: string[];
  normalizedConditions: string[];
  affectedConcept: string;
}

function parseNumericToken(token: string): number | null {
  const normalized = token.trim().toLowerCase();
  if (/^\d+(?:\.\d+)?$/.test(normalized)) {
    return Number(normalized);
  }
  const compound = normalized.match(
    /^(twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)[-\s]+(one|two|three|four|five|six|seven|eight|nine)$/,
  );
  if (compound) {
    const tens = TENS_WORDS[compound[1] ?? ""] ?? 0;
    const ones = ONES_WORDS[compound[2] ?? ""] ?? 0;
    return tens + ones;
  }
  const cleaned = normalized.replace(/[-\s]+/g, "");
  return NUMBER_WORDS[cleaned] ?? null;
}

export function extractDurationSignals(text: string): DurationSignal[] {
  const regex =
    /\b(\d+|(?:twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)[-\s]+(?:one|two|three|four|five|six|seven|eight|nine)|zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)[-\s]+(?:(calendar|business|working)[-\s]+)?(days?|weeks?|months?|hours?)\b/gi;

  const out: DurationSignal[] = [];
  const seen = new Set<string>();

  for (const match of text.matchAll(regex)) {
    const numStr = match[1] ?? "";
    const qualifierRaw = match[2]?.toLowerCase() ?? null;
    const unitRaw = (match[3] ?? "").toLowerCase();
    const amount = parseNumericToken(numStr);
    if (amount === null) continue;

    let unit: DurationSignal["unit"] = "days";
    let multiplier = 1;
    if (unitRaw.startsWith("hour")) {
      unit = "hours";
      multiplier = 1 / 24;
    } else if (unitRaw.startsWith("week")) {
      unit = "weeks";
      multiplier = 7;
    } else if (unitRaw.startsWith("month")) {
      unit = "months";
      multiplier = 30;
    }

    const qualifier: DurationSignal["qualifier"] =
      qualifierRaw === "calendar" || qualifierRaw === "business" || qualifierRaw === "working"
        ? qualifierRaw
        : null;

    const unitLabel = amount === 1 ? unit.slice(0, -1) : unit;
    const formattedValue = qualifier
      ? `${String(amount)} ${qualifier} ${unitLabel}`
      : `${String(amount)} ${unitLabel}`;

    const key = `${String(amount)}:${qualifier ?? ""}:${unit}`;
    if (seen.has(key)) continue;
    seen.add(key);

    out.push({
      raw: match[0].trim(),
      amount,
      unit,
      qualifier,
      normalizedDays: amount * multiplier,
      formattedValue,
    });
  }

  return out;
}

export function extractNumericSignals(text: string): NumericSignal[] {
  const out: NumericSignal[] = [];
  const seen = new Set<string>();

  for (const match of text.matchAll(/\$\s?(\d+(?:,\d{3})*(?:\.\d+)?)/g)) {
    const amount = Number((match[1] ?? "").replace(/,/g, ""));
    if (!Number.isFinite(amount)) continue;
    const key = `usd:${String(amount)}`;
    if (!seen.has(key)) {
      seen.add(key);
      out.push({ raw: match[0].trim(), amount, unit: "USD" });
    }
  }

  for (const match of text.matchAll(/\b(\d+(?:\.\d+)?)\s*%/g)) {
    const amount = Number(match[1] ?? "");
    if (!Number.isFinite(amount)) continue;
    const key = `pct:${String(amount)}`;
    if (!seen.has(key)) {
      seen.add(key);
      out.push({ raw: match[0].trim(), amount, unit: "%" });
    }
  }

  return out;
}

export function inferModality(text: string): ObligationModality {
  const lower = text.toLowerCase();
  if (
    /\bmust not\b|\bshall not\b|\bprohibited\b|\bnot allowed\b|\bnot eligible\b|\bno refunds?\b/.test(
      lower,
    )
  ) {
    return "prohibited";
  }
  if (/\bmust\b|\bshall\b|\brequired\b|\bmandatory\b|\bhave to\b/.test(lower)) {
    return "mandatory";
  }
  if (/\bmay\b|\bcan\b|\bpermitted\b|\ballowed\b|\beligible\b/.test(lower)) {
    return "permissive";
  }
  return "informational";
}

export function extractDomainTokens(text: string): string[] {
  const rawTokens = text
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, " ")
    .split(/\s+/)
    .filter((tok) => tok.length >= 3 && !/^\d+$/.test(tok));

  const out = new Set<string>();
  for (const tok of rawTokens) {
    if (NUMBER_WORDS[tok] !== undefined || STOP_WORDS.has(tok)) continue;
    const mapped = CONCEPT_SYNONYMS[tok] ?? tok;
    if (!STOP_WORDS.has(mapped)) {
      out.add(mapped);
    }
  }
  return [...out];
}

export function inferAffectedConcept(claim: ClaimDetailRecord): string {
  const combined = `${claim.claim.subject} ${claim.claim.predicate} ${claim.claim.claimStatement}`;
  const lower = combined.toLowerCase();
  const hasDuration = extractDurationSignals(combined).length > 0;

  if (/\brefund|return\b/.test(lower) && hasDuration) {
    return "refund eligibility window";
  }
  if (/\brefund|return\b/.test(lower) && /\bdigital|download|license\b/.test(lower)) {
    return "digital purchase refund exception";
  }
  if (/\brefund|return\b/.test(lower) && /\breceipt|invoice|proof\b/.test(lower)) {
    return "refund documentation requirement";
  }
  if (/\brefund|return\b/.test(lower)) {
    return "refund policy rule";
  }

  const tokens = extractDomainTokens(`${claim.claim.subject} ${claim.claim.predicate}`);
  return tokens.slice(0, 4).join(" ") || claim.claim.category;
}

export function extractRuleSignals(record: ClaimDetailRecord): StructuredRuleSignals {
  const quotesText = record.evidence
    .map((e) => e.evidence.verbatimQuote)
    .join(" ")
    .trim();
  const fullText = `${record.claim.claimStatement} ${record.claim.objectValue} ${record.claim.conditions.join(" ")} ${quotesText}`;
  const durations = extractDurationSignals(fullText);
  const numerics = extractNumericSignals(fullText);
  // Prefer verified source quotation for obligation modality so LLM paraphrasing cannot invent a modality shift
  const modalitySource =
    quotesText.length > 0 ? quotesText : `${record.claim.claimStatement} ${record.claim.predicate}`;
  const modality = inferModality(modalitySource);
  const domainTokens = extractDomainTokens(
    `${record.claim.subject} ${record.claim.predicate} ${record.claim.claimStatement} ${record.claim.conditions.join(" ")}`,
  );
  const normalizedConditions = [...record.claim.conditions]
    .map((c) => c.trim().toLowerCase().replace(/\s+/g, " "))
    .filter((c) => c.length > 0)
    .sort();

  return {
    durations,
    numerics,
    modality,
    domainTokens,
    normalizedConditions,
    affectedConcept: inferAffectedConcept(record),
  };
}

export function toEvidenceSnapshots(record: ClaimDetailRecord): EvidenceSnapshot[] {
  return record.evidence.map((item) => ({
    sectionId: item.evidence.sectionId,
    sectionHeading: item.sectionHeading,
    sectionPath: item.sectionPath,
    verbatimQuote: item.evidence.verbatimQuote,
    pageNo: item.evidence.pageNo,
    anchor: item.evidence.anchor,
  }));
}

export function extractGroundedTeamsAndProcesses(texts: string[]): {
  teams: string[];
  processes: string[];
} {
  const combined = texts.join("\n");
  const teams = new Set<string>();
  const processes = new Set<string>();

  for (const item of TEAM_PATTERNS) {
    if (item.pattern.test(combined)) {
      teams.add(item.label);
    }
  }
  for (const item of PROCESS_PATTERNS) {
    if (item.pattern.test(combined)) {
      processes.add(item.label);
    }
  }

  return {
    teams: [...teams].sort(),
    processes: [...processes].sort(),
  };
}
