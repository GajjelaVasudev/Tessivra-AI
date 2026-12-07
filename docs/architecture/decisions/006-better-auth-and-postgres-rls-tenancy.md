# ADR-006: Better Auth Organization RBAC & Fail-Closed PostgreSQL RLS

- **Status:** Finalized
- **Date:** 2026-12-04

## Context
Multi-tenant intelligence platforms cannot rely solely on developers remembering `WHERE org_id = ?` on every query. PostgreSQL superusers and table owners bypass RLS by default unless constrained.

## Decision
Use **Better Auth** (`organization()` plugin, Drizzle adapter, `advanced.database.generateId = "uuid"`) for session/identity and RBAC (`owner | admin | reviewer | editor | viewer`), paired with a strict 6-step auth bootstrap and three-role PostgreSQL topology: **`tessivra_migrator`** (schema owner), **`tessivra_connector`** (`LOGIN NOSUPERUSER NOBYPASSRLS NOINHERIT`, `GRANT tessivra_app TO tessivra_connector`, privileges limited to Better Auth bootstrap tables / `pgboss.*` and zero direct grants on domain tables), and **`tessivra_app`** (`NOLOGIN NOSUPERUSER NOBYPASSRLS`, non-owner). Verify user membership in `withAuthUserContext()` (setting transaction-local `set_config('app.current_user_id', userId, true)` for `membership_self_bootstrap FOR SELECT TO tessivra_connector` under `FORCE ROW LEVEL SECURITY`) *before* opening `withOrgContext(orgId, fn)` (`SET LOCAL ROLE tessivra_app` + `set_config('app.current_org_id', orgId, true)`), backed by scoped composite FKs on all tenant tables.

## Consequences
- **Positive:** Fail-closed DB-level tenant isolation even under connection pooling or buggy query filters.
- **Negative:** Background `pg-boss` jobs must explicitly unwrap `job.data.orgId` and open `withOrgContext()` for every unit of work.
- **Open Question:** Finalize MCP agent token scoping (per-user PAT vs Better Auth API key plugin) when implementing the MCP server.
