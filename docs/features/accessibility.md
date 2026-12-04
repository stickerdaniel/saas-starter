# Accessibility

When the project includes the test suite, the main public pages (home, sign-in, password reset, pricing, terms, and privacy) run automated axe-core checks against WCAG 2.1 AA rules in light and dark mode, with a few documented exceptions. Automated checks do not replace a manual audit. The template includes a skip-to-content link, semantic HTML throughout, and translated `aria-label` attributes. For visitors who ask for reduced motion, a lint rule requires sliding and flying transitions to respect `prefers-reduced-motion`, and a banned-pattern scan requires the `motion-safe:` prefix on spinners.

## Where to start in the code

- `apps/web/e2e/public-a11y.spec.ts` and `apps/web/e2e/utils/axe-test.ts` in the full template: the WCAG checks and their documented exceptions
- [`eslint/rules/`](../../eslint/rules/): accessibility lint rules such as `no-hardcoded-aria-label`
- [`require-motion-guard-transition.js`](../../packages/eslint-plugin/src/rules/require-motion-guard-transition.js): the reduced-motion lint rule for transitions and height keyframes
- [`apps/web/src/AGENTS.md`](../../apps/web/src/AGENTS.md): UI rules for localized accessibility copy and decorative controls
