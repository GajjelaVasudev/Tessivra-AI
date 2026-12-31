import { drizzleAdapter } from "@better-auth/drizzle-adapter";
import { betterAuth } from "better-auth";
import { organization } from "better-auth/plugins";
import type { AppDatabase } from "../db/client.js";
import * as schema from "../db/schema.js";
import { tessivraAc, tessivraRoles } from "./permissions.js";

export interface CreateTessivraAuthOptions {
  db: AppDatabase;
  secret: string;
  baseURL: string;
  trustedOrigins: string[];
  isProduction: boolean;
}

export function createTessivraAuth({
  db,
  secret,
  baseURL,
  trustedOrigins,
  isProduction,
}: CreateTessivraAuthOptions) {
  return betterAuth({
    secret,
    baseURL,
    trustedOrigins,
    database: drizzleAdapter(db, {
      provider: "pg",
      schema,
    }),
    emailAndPassword: {
      enabled: true,
    },
    session: {
      cookieCache: {
        enabled: false,
      },
    },
    advanced: {
      cookiePrefix: "tessivra",
      useSecureCookies: isProduction,
      defaultCookieAttributes: {
        httpOnly: true,
        sameSite: "lax",
        path: "/",
      },
    },
    plugins: [
      organization({
        ac: tessivraAc,
        roles: tessivraRoles,
        allowUserToCreateOrganization: true,
      }),
    ],
  });
}

export type TessivraAuth = ReturnType<typeof createTessivraAuth>;
