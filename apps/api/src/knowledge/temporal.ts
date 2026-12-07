import type { ClaimTemporalStatus } from "../db/schema.js";

const MONTHS: Record<string, number> = {
  january: 0,
  february: 1,
  march: 2,
  april: 3,
  may: 4,
  june: 5,
  july: 6,
  august: 7,
  september: 8,
  october: 9,
  november: 10,
  december: 11,
};

/**
 * Parses an explicit, grounded calendar date (ISO YYYY-MM-DD or unambiguous Gazette day-month-year).
 * Never infers or fabricates historical effective dates from relative durations or filenames.
 */
export function parseGroundedEffectiveDate(raw: string | null | undefined): Date | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed || /^(?:unknown|n\/a|none|null)$/i.test(trimmed)) {
    return null;
  }

  const isoMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
  if (isoMatch) {
    const year = Number(isoMatch[1]);
    const month = Number(isoMatch[2]) - 1;
    const day = Number(isoMatch[3]);
    const date = new Date(Date.UTC(year, month, day, 0, 0, 0, 0));
    if (
      date.getUTCFullYear() === year &&
      date.getUTCMonth() === month &&
      date.getUTCDate() === day
    ) {
      return date;
    }
    return null;
  }

  const dmyMatch =
    /^(\d{1,2})(?:st|nd|rd|th)?\s+(January|February|March|April|May|June|July|August|September|October|November|December),?\s+(\d{4})$/i.exec(
      trimmed,
    );
  if (dmyMatch) {
    const day = Number(dmyMatch[1]);
    const month = MONTHS[(dmyMatch[2] ?? "").toLowerCase()];
    const year = Number(dmyMatch[3]);
    if (month !== undefined) {
      const date = new Date(Date.UTC(year, month, day, 0, 0, 0, 0));
      if (
        date.getUTCFullYear() === year &&
        date.getUTCMonth() === month &&
        date.getUTCDate() === day
      ) {
        return date;
      }
    }
  }

  return null;
}

export interface DerivedTemporalFields {
  validFrom: Date | null;
  validUntil: Date | null;
  supersededAt: Date | null;
  temporalStatus: ClaimTemporalStatus;
}

export function deriveClaimTemporalFields(input: {
  effectiveDate: string | null | undefined;
  now?: Date;
  isActive?: boolean;
  isSuperseded?: boolean;
  validUntil?: Date | null;
  supersededAt?: Date | null;
}): DerivedTemporalFields {
  const now = input.now ?? new Date();
  const validFrom = parseGroundedEffectiveDate(input.effectiveDate);
  const validUntil = input.validUntil ?? null;
  const supersededAt = input.supersededAt ?? null;

  if (input.isSuperseded || supersededAt !== null) {
    return {
      validFrom,
      validUntil,
      supersededAt: supersededAt ?? now,
      temporalStatus: "superseded",
    };
  }

  if (input.isActive === false || (validUntil !== null && validUntil <= now)) {
    return {
      validFrom,
      validUntil,
      supersededAt,
      temporalStatus: "historical",
    };
  }

  if (validFrom !== null && validFrom > now) {
    return {
      validFrom,
      validUntil,
      supersededAt,
      temporalStatus: "future",
    };
  }

  return {
    validFrom,
    validUntil,
    supersededAt,
    temporalStatus: "current",
  };
}

/**
 * Checks whether two effective date windows overlap. Disjoint windows indicate temporal
 * succession rather than an active contradiction.
 * Open-ended or unverified windows conservatively return true so grounded checks can inspect scope.
 */
export function doEffectiveWindowsOverlap(
  a: { validFrom: Date | null; validUntil: Date | null },
  b: { validFrom: Date | null; validUntil: Date | null },
): boolean {
  const aStart = a.validFrom ? a.validFrom.getTime() : Number.NEGATIVE_INFINITY;
  const aEnd = a.validUntil ? a.validUntil.getTime() : Number.POSITIVE_INFINITY;
  const bStart = b.validFrom ? b.validFrom.getTime() : Number.NEGATIVE_INFINITY;
  const bEnd = b.validUntil ? b.validUntil.getTime() : Number.POSITIVE_INFINITY;
  return aStart < bEnd && bStart < aEnd;
}
