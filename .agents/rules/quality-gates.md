# Frontend Quality Gates

Every frontend change must pass these gates before being reported complete:

1. **Code quality:** `npm run typecheck`, ESLint on modified files, Prettier format check, and `npm run build` exit `0`.
2. **Real application wiring:** Loading, empty, error, and success states implemented; existing API contracts and permissions (`execution.run`, `proposal.approve`, etc.) preserved.
3. **Browser verification:** Run the app (or Playwright mocked E2E) and inspect desktop (`1440×900`), tablet (`768×1024`), and mobile (`390×844`) viewports.
4. **Accessibility:** Keyboard navigation, visible focus rings, semantic landmarks/labels, color contrast, and `prefers-reduced-motion` verified.
5. **Honest reporting:** Clearly separate what was verified in a real browser, what used mocks, and what remains unverified. Never fabricate screenshots or test results.
