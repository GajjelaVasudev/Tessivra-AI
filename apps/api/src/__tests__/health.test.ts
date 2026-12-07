import request from "supertest";
import { describe, expect, it } from "vitest";
import { createApp } from "../app.js";
import { parseEnv } from "../config/env.js";

describe("API environment configuration", () => {
  it("parses valid environment configuration with defaults", () => {
    const parsed = parseEnv({
      DATABASE_URL: "postgresql://tessivra:secret@localhost:5433/tessivra",
    });

    expect(parsed.NODE_ENV).toBe("development");
    expect(parsed.PORT).toBe(4000);
    expect(parsed.CORS_ORIGIN).toBe("http://localhost:5173");
  });

  it("rejects missing, invalid, or unsafe environment configuration", () => {
    expect(() => parseEnv({})).toThrow(/DATABASE_URL/i);
    expect(() => parseEnv({ DATABASE_URL: "mysql://localhost/test" })).toThrow(/postgres/i);
    expect(() =>
      parseEnv({
        DATABASE_URL: "postgresql://tessivra:secret@localhost:5433/tessivra",
        UPLOAD_STORAGE_DIR: "./apps/web/public",
      }),
    ).toThrow(/outside apps\/web/i);
    expect(() =>
      parseEnv({
        DATABASE_URL: "postgresql://tessivra:secret@localhost:5433/tessivra",
        MAX_UPLOAD_BYTES: String(25 * 1024 * 1024),
      }),
    ).toThrow(/MAX_UPLOAD_BYTES/i);
  });
});

describe("API health & OpenAPI endpoints", () => {
  const baseEnv = { CORS_ORIGIN: "http://localhost:5173" };

  it("returns 200 ok on GET /api/health with restricted CORS header", async () => {
    const app = createApp({
      env: baseEnv,
      checkDatabase: () =>
        Promise.resolve({
          connected: true,
          latencyMs: 1.2,
          pgvector: { installed: true, version: "0.8.0" },
        }),
    });

    const res = await request(app).get("/api/health").set("Origin", "http://localhost:5173");
    expect(res.status).toBe(200);
    expect(res.headers["access-control-allow-origin"]).toBe("http://localhost:5173");
    expect(res.body).toMatchObject({
      status: "ok",
      service: "tessivra-api",
    });
  });

  it("returns 200 ok on GET /api/health/db when PostgreSQL and pgvector are ready", async () => {
    const app = createApp({
      env: baseEnv,
      checkDatabase: () =>
        Promise.resolve({
          connected: true,
          latencyMs: 2.5,
          pgvector: { installed: true, version: "0.8.0" },
        }),
    });

    const res = await request(app).get("/api/health/db");
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      status: "ok",
      database: "connected",
      pgvector: { installed: true, version: "0.8.0" },
    });
  });

  it("returns 503 degraded when pgvector extension is missing", async () => {
    const app = createApp({
      env: baseEnv,
      checkDatabase: () =>
        Promise.resolve({
          connected: true,
          latencyMs: 1.8,
          pgvector: { installed: false, version: null },
        }),
    });

    const res = await request(app).get("/api/health/db");
    expect(res.status).toBe(503);
    expect(res.body).toMatchObject({
      status: "degraded",
      database: "connected",
      error: { code: "PGVECTOR_MISSING" },
    });
  });

  it("returns 503 error without exposing credentials when database check throws", async () => {
    const app = createApp({
      env: baseEnv,
      checkDatabase: () =>
        Promise.reject(
          new Error("connect ECONNREFUSED postgresql://user:supersecret@localhost:5433"),
        ),
    });

    const res = await request(app).get("/api/health/db");
    expect(res.status).toBe(503);
    const serialized = JSON.stringify(res.body);
    expect(serialized).not.toContain("supersecret");
    expect(serialized).not.toContain("ECONNREFUSED");
    expect(res.body).toMatchObject({
      status: "error",
      database: "unavailable",
      error: { code: "DB_UNAVAILABLE" },
    });
  });

  it("serves OpenAPI 3.1 JSON spec at GET /api/openapi.json and 404 for unknown routes", async () => {
    const app = createApp({
      env: baseEnv,
      checkDatabase: () =>
        Promise.resolve({
          connected: true,
          latencyMs: 1,
          pgvector: { installed: true, version: "0.8.0" },
        }),
    });

    const specRes = await request(app).get("/api/openapi.json");
    expect(specRes.status).toBe(200);
    expect(specRes.body).toMatchObject({
      openapi: "3.1.0",
      info: { title: "Tessivra AI API" },
    });

    const notFoundRes = await request(app).get("/api/unknown");
    expect(notFoundRes.status).toBe(404);
    expect(notFoundRes.body).toMatchObject({
      error: { code: "NOT_FOUND" },
    });
  });
});
