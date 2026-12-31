import { expect, test } from "@playwright/test";

const VIEWPORTS = [
  { name: "desktop-1440", width: 1440, height: 900 },
  { name: "laptop-1280", width: 1280, height: 800 },
  { name: "tablet-768", width: 768, height: 1024 },
  { name: "mobile-390", width: 390, height: 844 },
  { name: "mobile-360", width: 360, height: 780 },
] as const;

async function mockUnauthenticatedApi(page: import("@playwright/test").Page) {
  await page.route("**/api/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/session/context") {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          authenticated: false,
          user: null,
          activeOrganization: null,
          memberships: [],
          permissions: {},
        }),
      });
      return;
    }
    if (path === "/api/health") {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ status: "ok", service: "api", version: "0.1.0", uptimeSeconds: 1 }),
      });
      return;
    }
    if (path === "/api/health/db") {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          status: "ok",
          database: "connected",
          latencyMs: 1,
          pgvector: { installed: true, version: "0.8.0" },
        }),
      });
      return;
    }
    await route.fulfill({ status: 200, contentType: "application/json", body: "{}" });
  });
}

test("Landing page renders all 4 approved sections, exact copy distinctions, and interactive controls with zero console errors", async ({
  page,
}) => {
  const consoleErrors: string[] = [];
  page.on("console", (msg) => {
    if (msg.type() === "error") consoleErrors.push(msg.text());
  });

  await mockUnauthenticatedApi(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");

  // Section 1 — Hero
  await expect(page.getByRole("heading", { level: 1 })).toContainText("Change one line.");
  await expect(page.getByText("3 potential impacts · 1 ruled out · Awaiting review")).toBeVisible();
  await expect(page.getByText("Different rule · Not affected")).toBeVisible();
  await expect(page.getByText(/7 days of purchase/i)).toBeVisible();
  await expect(page.getByText(/7 days of delivery/i).first()).toBeVisible();
  await expect(page.getByText(/7 days after receipt/i)).toBeVisible();

  // Section 2 — Follow the Change (Step 3 default + purchase vs delivery distinction)
  await page.getByRole("button", { name: "See it in action" }).first().click();
  await expect(
    page.getByRole("heading", { name: /Every impact comes with its reason/i }),
  ).toBeVisible();
  await expect(page.getByText(/rather than delivery or receipt/i)).toBeVisible();

  // Step 4 — illustrative Approve/Reject controls (local only, zero backend call)
  await page.getByRole("button", { name: /04\s+Review and approve/i }).click();
  await page.getByRole("button", { name: "Approve", exact: true }).click();
  await expect(page.getByText(/Visual example only — marked approved locally/i)).toBeVisible();

  // Section 3 — You Stay in Control
  await expect(
    page.getByRole("heading", { name: /Your knowledge\.\s*Your decision/i }),
  ).toBeVisible();
  await expect(page.getByText("Access follows roles")).toBeVisible();
  await expect(page.getByText("Evidence on every finding")).toBeVisible();
  await expect(page.getByText("Approval before action")).toBeVisible();

  // Section 4 — Final CTA & Footer
  await expect(
    page.getByRole("heading", { name: /What will your next change touch/i }),
  ).toBeVisible();
  await expect(page.getByText("© 2027 Tessivra AI")).toBeVisible();

  // Placeholder notice for unconfigured Book a demo URL (aria-disabled intentionally set)
  await page.getByRole("button", { name: "Book a demo" }).first().click({ force: true });
  await expect(page.getByText(/does not have a configured destination URL yet/i)).toBeVisible();

  // Sign in opens existing auth screen
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByText("Sign in to Tessivra AI")).toBeVisible();

  expect(consoleErrors).toEqual([]);
});

test("Landing page has zero horizontal overflow and captures screenshots across all 5 viewports", async ({
  page,
}) => {
  await mockUnauthenticatedApi(page);

  for (const vp of VIEWPORTS) {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.setViewportSize({ width: vp.width, height: vp.height });
    await page.goto("/");
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();

    // Ensure DOM-measured ResizeObserver thread has rendered with valid coordinates
    await expect(page.locator("main > svg")).toBeAttached();
    const threadStats = await page.evaluate(() => {
      const svg = globalThis.document.querySelector("main > svg");
      if (!svg) return null;
      const paths = [...svg.querySelectorAll("path")].map((p) => p.getAttribute("d") ?? "");
      return {
        height: Number(svg.getAttribute("height") ?? 0),
        pathCount: paths.length,
        hasNaN: paths.some((d) => d.includes("NaN")),
      };
    });
    expect(threadStats, `Continuous ChangeThread SVG missing at ${vp.name}`).not.toBeNull();
    expect(threadStats?.hasNaN, `NaN coordinate in ChangeThread at ${vp.name}`).toBe(false);
    expect(threadStats?.height ?? 0).toBeGreaterThan(1000);

    const overflow = await page.evaluate(() => {
      const root = globalThis.document.documentElement;
      return root.scrollWidth > root.clientWidth;
    });
    expect(overflow, `Horizontal overflow detected at ${vp.name}`).toBe(false);

    await page.screenshot({
      path: `test-results/landing-${vp.name}.png`,
      fullPage: true,
    });
  }

  // Capture explicit desktop transition views for Hero->S2, S2->S3, and S3->CTA
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await page.evaluate(() => {
    const h = globalThis.document.documentElement.scrollHeight;
    globalThis.window.scrollTo({ top: h, behavior: "instant" });
  });
  await page.waitForTimeout(180);
  await page.screenshot({ path: "test-results/transition-s3-to-cta.png" });

  await page.evaluate(() => {
    const s2 = globalThis.document.getElementById("follow-the-change");
    if (s2) globalThis.window.scrollTo({ top: s2.offsetTop - 480, behavior: "instant" });
  });
  await page.waitForTimeout(180);
  await page.screenshot({ path: "test-results/transition-hero-to-s2.png" });

  await page.evaluate(() => {
    const s3 = globalThis.document.getElementById("stay-in-control");
    if (s3) globalThis.window.scrollTo({ top: s3.offsetTop - 360, behavior: "instant" });
  });
  await page.waitForTimeout(180);
  await page.screenshot({ path: "test-results/transition-s2-to-s3.png" });

  await page.evaluate(() => {
    const s3 = globalThis.document.getElementById("stay-in-control");
    if (s3) globalThis.window.scrollTo({ top: s3.offsetTop + 120, behavior: "instant" });
  });
  await page.waitForTimeout(180);
  await page.screenshot({ path: "test-results/transition-control-nodes.png" });
});

test("Landing page supports mobile navigation and prefers-reduced-motion", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await mockUnauthenticatedApi(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");

  await page.getByRole("button", { name: "Open navigation menu" }).click();
  await expect(page.getByRole("navigation", { name: "Mobile navigation" })).toBeVisible();
  await page
    .getByRole("navigation", { name: "Mobile navigation" })
    .getByRole("button", { name: "How it works" })
    .click();
  await expect(
    page.getByRole("heading", { name: /Every impact comes with its reason/i }),
  ).toBeVisible();
});
