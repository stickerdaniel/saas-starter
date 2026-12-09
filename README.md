# saas-starter

[![Static Checks](https://github.com/stickerdaniel/saas-starter/actions/workflows/static-checks.yml/badge.svg)](https://github.com/stickerdaniel/saas-starter/actions/workflows/static-checks.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-%233fb950)](https://opensource.org/licenses/MIT)

<!-- template-only -->

saas-starter is an open-source SaaS app built with SvelteKit and Convex. It includes sign-in, billing, transactional email, a support chat, an admin panel and an MCP server. The repository also contains regression guards, preview deployments and an upstream sync that brings fixes into derived projects. [Cadenza](https://cadenza.page), the hosted version of [LinkedIn MCP](https://github.com/stickerdaniel/linkedin-mcp-server), runs on it.

[Live demo](https://saas.daniel.sticker.name) | [Docs](https://saas.daniel.sticker.name/en/docs) | [Quick start](#quick-start)

<!-- /template-only -->

## Quick Start

<!-- template-only -->

```bash
bun create saas-starter@latest my-app
cd my-app && bun run dev
```

<!-- /template-only -->

The project needs Bun 1.4.0 or newer. Sign in with `admin@local.dev` / `LocalDevAdmin123!`. The [docs](docs/README.md) cover setup, deployment and every feature.

## License

MIT
