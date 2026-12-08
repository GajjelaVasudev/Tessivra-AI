import { z } from "zod";
import type { IntegrationRepository } from "../db/integration-repository.js";
import type { IntegrationEventRow } from "../db/integration-schema.js";
import { AppError } from "../middleware/error-handler.js";
import { redactSensitiveObject } from "./credentials.js";
import { sanitizeExternalText } from "./security.js";
import {
  INTEGRATION_EVENT_TYPES,
  type NormalizedIntegrationEventInput,
} from "./types.js";

const DEFAULT_REPLAY_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

export const NormalizedEventEnvelopeSchema = z.object({
  externalEventId: z.string().trim().min(1).max(255),
  externalResourceId: z.string().trim().min(1).max(255).nullable().optional(),
  eventType: z.enum(INTEGRATION_EVENT_TYPES),
  sourceRevision: z.string().trim().min(1).max(255).nullable().optional(),
  sourceOccurredAt: z.coerce.date().nullable().optional(),
  coalesceKey: z.string().trim().min(1).max(255).nullable().optional(),
  verifiedMetadata: z.record(z.string(), z.unknown()).optional(),
});

export interface EventInboxReceiveResult {
  event: IntegrationEventRow;
  accepted: boolean;
  duplicate: boolean;
  supersededCount: number;
}

export class NormalizedEventInboxService {
  private readonly repository: IntegrationRepository;
  private readonly maxEventAgeMs: number;

  constructor(options: {
    repository: IntegrationRepository;
    maxEventAgeMs?: number;
  }) {
    this.repository = options.repository;
    this.maxEventAgeMs = options.maxEventAgeMs ?? DEFAULT_REPLAY_WINDOW_MS;
  }

  /**
   * Validates, sanitizes, and atomically persists an external event before downstream queuing.
   * Rejects replayed/expired timestamps beyond `maxEventAgeMs` and deduplicates repeated
   * `(connectionId, externalEventId)` deliveries cleanly.
   */
  async receiveNormalizedEvent(
    rawInput: NormalizedIntegrationEventInput,
    options?: { enforceReplayWindow?: boolean },
  ): Promise<EventInboxReceiveResult> {
    const parsed = NormalizedEventEnvelopeSchema.parse({
      externalEventId: rawInput.externalEventId,
      externalResourceId: rawInput.externalResourceId ?? null,
      eventType: rawInput.eventType,
      sourceRevision: rawInput.sourceRevision ?? null,
      sourceOccurredAt: rawInput.sourceOccurredAt ?? null,
      coalesceKey: rawInput.coalesceKey ?? null,
      verifiedMetadata: rawInput.verifiedMetadata ?? {},
    });

    if (options?.enforceReplayWindow && parsed.sourceOccurredAt) {
      const ageMs = Date.now() - parsed.sourceOccurredAt.getTime();
      if (ageMs > this.maxEventAgeMs) {
        throw new AppError(
          400,
          "EVENT_REPLAY_WINDOW_EXCEEDED",
          "External event timestamp is outside the accepted replay window",
        );
      }
    }

    const sanitizedMeta = redactSensitiveObject(parsed.verifiedMetadata ?? {}) as Record<
      string,
      unknown
    >;
    if (typeof sanitizedMeta.title === "string") {
      sanitizedMeta.title = sanitizeExternalText(sanitizedMeta.title, 255);
    }

    const result = await this.repository.ingestEvent({
      organizationId: rawInput.organizationId,
      connectionId: rawInput.connectionId,
      connectorType: rawInput.connectorType,
      externalEventId: parsed.externalEventId,
      externalResourceId: parsed.externalResourceId ?? null,
      eventType: parsed.eventType,
      sourceRevision: parsed.sourceRevision ?? null,
      sourceOccurredAt: parsed.sourceOccurredAt ?? null,
      verifiedMetadata: sanitizedMeta,
      coalesceKey: parsed.coalesceKey ?? null,
    });

    return {
      event: result.event,
      accepted: result.inserted,
      duplicate: !result.inserted,
      supersededCount: result.supersededCount,
    };
  }
}
