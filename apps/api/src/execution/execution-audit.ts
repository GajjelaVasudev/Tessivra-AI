import {
  remediationExecutionEvents,
  type ExecutionActorType,
  type RemediationExecutionEventRow,
} from "../db/execution-schema.js";
import type { AppDatabase } from "../db/client.js";

const REDACTED_KEYS = new Set([
  "token",
  "accessToken",
  "access_token",
  "authorization",
  "privateKey",
  "private_key",
  "privateKeyPem",
  "secret",
  "password",
]);

function sanitizePayload(payload: Record<string, unknown>): Record<string, unknown> {
  const clean: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(payload)) {
    if (REDACTED_KEYS.has(key)) {
      clean[key] = "[REDACTED]";
      continue;
    }
    if (value && typeof value === "object" && !Array.isArray(value)) {
      clean[key] = sanitizePayload(value as Record<string, unknown>);
      continue;
    }
    clean[key] = value;
  }
  return clean;
}

export async function appendExecutionEvent(
  db: AppDatabase,
  input: {
    organizationId: string;
    executionId: string;
    eventType: string;
    actorType: ExecutionActorType;
    actorId: string;
    eventPayload?: Record<string, unknown>;
  },
): Promise<RemediationExecutionEventRow> {
  const [event] = await db
    .insert(remediationExecutionEvents)
    .values({
      organizationId: input.organizationId,
      executionId: input.executionId,
      eventType: input.eventType,
      actorType: input.actorType,
      actorId: input.actorId,
      eventPayload: sanitizePayload(input.eventPayload ?? {}),
    })
    .returning();
  if (!event) {
    throw new Error("Failed to append remediation execution event");
  }
  return event;
}
