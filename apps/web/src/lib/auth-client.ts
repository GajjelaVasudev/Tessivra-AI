import { organizationClient } from "better-auth/client/plugins";
import { createAuthClient } from "better-auth/react";

const baseURL =
  typeof import.meta.env.VITE_API_BASE_URL === "string" &&
  import.meta.env.VITE_API_BASE_URL.trim().length > 0
    ? import.meta.env.VITE_API_BASE_URL.trim()
    : typeof window !== "undefined"
      ? window.location.origin
      : "http://localhost:4000";

export const authClient = createAuthClient({
  baseURL,
  plugins: [organizationClient()],
});
