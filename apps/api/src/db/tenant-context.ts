import { AsyncLocalStorage } from "node:async_hooks";
import { sql } from "drizzle-orm";
import type { PgTransactionConfig } from "drizzle-orm/pg-core";
import type { AppDatabase } from "./client.js";

export type TenantTransactionCallback<T = unknown> = (
  tx: Parameters<Parameters<AppDatabase["transaction"]>[0]>[0],
) => Promise<T>;

export interface TenantExecutionStore {
  organizationId: string;
  baseDb: AppDatabase;
  tx: AppDatabase | null;
}

const tenantStorage = new AsyncLocalStorage<TenantExecutionStore>();

export const APP_RLS_ROLE = "tessivra_app";

/**
 * Returns the active transaction-scoped tenant Drizzle handle when executing inside
 * `runWithTenantTransaction`, or the scoped base handle otherwise.
 */
export function getActiveTenantDb(fallbackDb: AppDatabase): AppDatabase {
  const store = tenantStorage.getStore();
  return store?.tx ?? fallbackDb;
}

export function getActiveTenantOrganizationId(): string | null {
  return tenantStorage.getStore()?.organizationId ?? null;
}

function bindProxyValue(target: object, prop: PropertyKey): unknown {
  const value: unknown = Reflect.get(target, prop, target);
  if (typeof value === "function") {
    return (value as (...args: unknown[]) => unknown).bind(target);
  }
  return value;
}

/**
 * Wraps an `AppDatabase` handle so:
 * - inside `runWithTenantTransaction`, all queries and nested transactions share the RLS transaction;
 * - inside `runWithTenantScope` (used by workers between long external API calls), every `.transaction()`
 *   call automatically binds a fresh `tessivra_app` + `app.org_id` transaction cleanly without
 *   holding database locks across HTTP calls to Docling or Gemini.
 */
export function createTenantAwareDatabaseProxy(baseDb: AppDatabase): AppDatabase {
  return new Proxy(baseDb, {
    get(target, prop) {
      const store = tenantStorage.getStore();
      if (store?.tx) {
        return bindProxyValue(store.tx, prop);
      }

      if (store && prop === "transaction") {
        return async <T>(
          cb: TenantTransactionCallback<T>,
          config?: PgTransactionConfig,
        ): Promise<T> => {
          return target.transaction(async (tx) => {
            await tx.execute(sql`SELECT set_config('role', ${APP_RLS_ROLE}, true)`);
            await tx.execute(sql`SELECT set_config('app.org_id', ${store.organizationId}, true)`);
            const txAsDb = tx as unknown as AppDatabase;
            return tenantStorage.run(
              { organizationId: store.organizationId, baseDb: target, tx: txAsDb },
              () => cb(tx),
            );
          }, config);
        };
      }

      return bindProxyValue(target, prop);
    },
  });
}

/**
 * Enters an organization-scoped worker execution block without holding open a long transaction
 * across external HTTP requests (Docling, Gemini, Google Drive, GitHub). Any `.transaction()`
 * executed on the tenant-aware DB proxy automatically binds RLS (`role` + `app.org_id`).
 */
export async function runWithTenantScope<T>(
  baseDb: AppDatabase,
  organizationId: string,
  fn: () => Promise<T>,
): Promise<T> {
  const normalizedOrgId = organizationId.trim();
  if (!normalizedOrgId) {
    throw new Error("organizationId is required for worker tenant scope");
  }

  const existing = tenantStorage.getStore();
  if (existing) {
    if (existing.organizationId !== normalizedOrgId) {
      throw new Error(
        `Tenant scope conflict: active org ${existing.organizationId} cannot switch to ${normalizedOrgId}`,
      );
    }
    return fn();
  }

  return tenantStorage.run({ organizationId: normalizedOrgId, baseDb, tx: null }, fn);
}

/**
 * Opens a PostgreSQL transaction bound to the non-superuser `tessivra_app` role
 * and transaction-local `app.org_id` setting (`is_local = true`). Both the role switch
 * and `app.org_id` automatically revert on COMMIT/ROLLBACK before returning to pg.Pool.
 */
export async function runWithTenantTransaction<T>(
  baseDb: AppDatabase,
  organizationId: string,
  fn: (tx: AppDatabase) => Promise<T>,
): Promise<T> {
  const normalizedOrgId = organizationId.trim();
  if (!normalizedOrgId) {
    throw new Error("organizationId is required to enter a tenant RLS transaction");
  }

  const existing = tenantStorage.getStore();
  if (existing?.tx) {
    if (existing.organizationId !== normalizedOrgId) {
      throw new Error(
        `Tenant context conflict: active org ${existing.organizationId} cannot switch to ${normalizedOrgId}`,
      );
    }
    return fn(existing.tx);
  }

  return baseDb.transaction(async (tx) => {
    await tx.execute(sql`SELECT set_config('role', ${APP_RLS_ROLE}, true)`);
    await tx.execute(sql`SELECT set_config('app.org_id', ${normalizedOrgId}, true)`);

    const txAsDb = tx as unknown as AppDatabase;
    return tenantStorage.run(
      { organizationId: normalizedOrgId, baseDb, tx: txAsDb },
      () => fn(txAsDb),
    );
  });
}
