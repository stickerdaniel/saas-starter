# Agents and SEO

## AI agents

When an AI agent asks a marketing page for `Accept: text/markdown`, it gets a structured markdown version with YAML frontmatter instead of HTML. An unknown public markdown URL returns a short markdown 404 with recovery links. `/llms.txt` lists the public pages, the developer resources, the [MCP server](mcp.md), and what the template does not expose, so an agent knows what it can and cannot do with your product. `/.well-known/mcp/server-card.json` names the MCP endpoint, and the footer links the docs while the catalog publishes them.

The markdown variant sets `Vary: Accept` and stays private because CF Edge and most shared caches do not key on `Vary`.

## Search and social

Every page outputs OpenGraph tags and Twitter Cards. Indexable pages also get a canonical URL and `hreflang` alternates for all languages plus `x-default`; private and `noindex` pages leave both out. Sitemap dates come only from authored content metadata, and the localized homepages publish `WebSite` and `Organization` JSON-LD. The organization takes its name, postal address, and support email from `packages/product-config/src/config/legal.ts`.

The social card is `apps/web/static/og-image.png` (1200x630), and the landing page also links one tour of the hero's desk computer as an `og:video` loop. `bun run --filter @repo/web record:og-video <landing page URL>` records both from the running app: the hero headline beside a close-up of its desk computer, with the poster taken from the same tour. It needs ffmpeg with libx264 and Playwright's Chromium. The generated modules carry each file's content hash, which is what makes social platforms fetch the new card instead of the cached one for links that were already shared. They also carry a hash of `hero.tagline`, the desk computer, the theme tokens, the marketing font and the recording layout, so a unit test fails when one of them changes without a new recording. The script refuses a server whose headline or figure differs from the checkout, so record against `bun run dev` of the checkout. A fork that keeps a hand-made card instead removes the `video` prop from the landing page, deletes `og-video.mp4`, `og-video.generated.ts`, the `/og-video.mp4` route, `scripts/og-video.test.ts` and the MP4 preview test in `e2e/public-agent-surface.spec.ts`, then replaces the image and runs `bun run --filter @repo/web generate:og-image-url`. `bun run --filter @repo/web capture:og-image --route /en --selector '<element>'` captures that image at 1200x630 and under 300 kB from the app running under `bun run dev`. It updates the image URL too, so `generate:og-image-url` is not needed after it. `--fit-safe-area` puts the whole element into the middle of the card: without it, a wide element fills the card and a square preview such as WhatsApp's cuts off its sides. The command prints the path of a second image that shows the square cut and an 80 px thumbnail, so you can see whether the name is readable.

Apple Messages and Discord play `og:video`; other clients fall back to `og:image`. The `/og-video.mp4` route serves `apps/web/src/lib/assets/og-video.mp4` with byte ranges, because Apple's link previews drop a video whose server answers `Range: bytes=0-1` with a 200, and static assets on Cloudflare Workers do. Pages without the `video` prop on `SEOHead` render no video tags.

## Where to start in the code

- [`apps/web/src/lib/markdown/marketing.ts`](../../apps/web/src/lib/markdown/marketing.ts): markdown responses and `/llms.txt`
- [`apps/web/src/lib/content/llms.txt`](../../apps/web/src/lib/content/llms.txt): the authored `/llms.txt` template, including its access limits
- The `page.md.ts` file next to each marketing page, for example the [pricing page's](../../apps/web/src/routes/%5B%5Blang%5D%5D/%28marketing%29/pricing/page.md.ts)
- [`apps/web/src/lib/components/SEOHead.svelte`](../../apps/web/src/lib/components/SEOHead.svelte) and [`apps/web/src/lib/seo/structured-data.ts`](../../apps/web/src/lib/seo/structured-data.ts)
- [`packages/product-config/src/config/site.ts`](../../packages/product-config/src/config/site.ts): publisher metadata and repository links
