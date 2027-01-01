# Application code guidance

A fix that earns a guard takes the earliest mechanism in the root [Regression guards](../../../AGENTS.md#regression-guards) order, starting with a type.

This scope covers SvelteKit application code under `src/`. Backend-specific rules in `packages/backend/confect/AGENTS.md` and route-specific rules in `apps/web/src/routes/AGENTS.md` take precedence in their directories.

## Stack and structure

- SvelteKit, Svelte 5 runes, Tailwind CSS v4, shadcn-svelte
- Convex backend and realtime client
- Better Auth through the local Convex component install
- Tolgee with URL-based locales

Use existing structure: general app UI in `src/lib/components`, chat UI in `src/lib/chat`, registry blocks in `apps/web/src/blocks`, where `apps/web/jsrepo.config.ts` installs them, localized pages under `apps/web/src/routes/[[lang]]`, translations in `packages/product-config/src/i18n`, shared i18n logic in `src/lib/i18n`, and server hooks in `apps/web/src/hooks.server.ts`.

## Svelte and UI

Load the `svelte-core-bestpractices` skill before writing or reviewing Svelte modules or components.

- Use Svelte 5 runes and current event syntax.
- Before adding an `$effect` or `$effect.pre`, confirm its updates settle, including feedback through called functions and DOM changes.
- Stay as close to upstream shadcn-svelte as possible: add components and patterns from its registry with the CLI and keep their structure, classes and behaviour, so registry updates stay small. Deviate only where a product, security or accessibility requirement demands it, and keep the deviation minimal and explained next to the code. When refreshing a component, compare the current registry code with its documented deviations and carry over only those still required. When the registry has no fit, prefer registered component resources before creating a component.
- Use the existing shadcn-svelte primitives for app UI: `Button` for native buttons, `Dialog` for native dialogs, `Tooltip` for HTML `title` tooltips and `Button` `title`, `Checkbox` for checkbox inputs, `Select`, `Textarea`, and `Input` for text/email/password/search/tel/url/number inputs, including the default-text form. `local/prefer-shadcn-primitives` enforces these recognizable source patterns in staged and CI lint.
  - Path exemptions cover all of this rule's checks: the existing shadcn `components/ui` wrappers, all of `packages/emails/src/**` including future templates/layouts/components, `ai-elements`, `prompt-kit`, test-fixtures, and `obfuscated-email.svelte`. Email HTML is not app shadcn UI; app/admin email-settings files remain gated. Other ESLint checks still apply.
  - Outside those paths, `{...props}` permits only a bits-ui native button host; iframe/link `title` permits only that element's title; native file/hidden input types remain allowed but do not waive title or other controls. A non-dialog overlay's `role="dialog"` is not a native dialog. Other component `title` props, dynamic input types, and Switch/radio judgments are outside this bounded signature; do not expand the rule by guessing.
- `apps/web/vite.config.ts` resolves `tailwind-variants` to `tailwind-variants/lite`, which does not merge classes. Pass every `tv()` result straight into `cn()`, with caller classes as further `cn()` arguments; `local/variants-through-cn` enforces it. The email build keeps the full entry.
- Use project theme tokens when importing external blocks.
- Prefer global Tailwind utilities for shared patterns over repeated component-local styles.
- An open dialog, popover or preview refits to the live viewport and budgets for its own chrome instead of freezing dimensions captured when it opened; `min()` with `dvh` and `dvw` does this without resize handlers.
- Shadowed surfaces use a translucent `ring-1 ring-foreground/10`; avoid muddy solid borders beside shadows.
- A horizontal-only scroller pairs `overflow-x-auto` with `overflow-y-hidden`: `overflow-x` alone makes the y axis scrollable too, and a 1px vertical overflow there takes the page's first wheel gesture.
- Use `cmdOrCtrl` / `optionOrAlt` for platform-specific shortcut labels.
- Localize all user-facing and accessibility strings. Never hardcode English `aria-label` or `.sr-only` copy.
- Decorative non-functional controls must be removed from the accessibility tree.
- Use keyed `{#each}` blocks with stable identities.

General animation craft lives in the `emil-design-eng` skill. Prefer CSS for simple motion, honor reduced-motion preferences, and avoid adding animation without a clear interaction purpose.

## Internationalization

- Edit the committed `packages/product-config/src/i18n/*.json` files directly; live Tolgee is an explicit opt-in (see the root `AGENTS.md`).
- Add every new key to all supported locale files with idiomatic translations.
- Key names use nested objects, never literal dots in leaf names.
- The locale registry in `packages/product-config/src/i18n/languages.ts` is canonical; run `bun run --filter @repo/web i18n:sync` after adding or removing a locale or a top-level section.

## Environment access

SvelteKit exposes only the variables listed in `apps/web/src/env.ts`; Varlock still validates every value. Declare `PUBLIC_*` variables there with `public: true, static: true` and import them from `$app/env/public`, so they stay build-time values. Use `$app/env/private` only for genuinely runtime-provided server secrets. Never access private environment values from client code.

## SEO and public markdown

Every new page includes `SEOHead`. Localized pages use translated `meta.*` title and description keys in every locale. Titles contain only the page name; `SEOHead` appends the configured brand.

Public marketing pages may serve agent-facing markdown from the same URL through `Accept: text/markdown`. Put the source in sibling `page.md.ts`, keep it aligned with the human page, and preserve any contact-address obfuscation. `/llms.txt` remains the discovery entrypoint.

## Testing hooks

Use accessible roles and labels first. Add `data-testid` only when semantic selection is not stable; use lowercase kebab-case and describe the element or action rather than visual placement.

## Unit tests

Load a module graph that a test first reaches through a dynamic import with a top-level `await import()` in the test file.

In page tests, a `goto` mock must not resolve without changing `page.url`: a page that navigates until its URL changes fills the heap, and no test timeout fires.
