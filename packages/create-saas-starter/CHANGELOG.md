# Changelog

Sections after 0.3.2 come from the fragments in [changelog.d](changelog.d).

## 0.5.0 (2027-01-02)

### Features

- A new project publishes no docs at `/docs` unless you choose them. ([#2238](https://github.com/stickerdaniel/saas-starter/pull/2238))
- The CLI asks about the starter docs with No preselected, and `--with-docs` skips it. ([#2243](https://github.com/stickerdaniel/saas-starter/pull/2243))

### Bug Fixes

- The closing message names the Git steps that turn on the commit hooks. ([#2176](https://github.com/stickerdaniel/saas-starter/pull/2176))
- The CLI creates projects in folders that the private group of their owner can write to. ([#2229](https://github.com/stickerdaniel/saas-starter/pull/2229))
- The default template revision is `838c26f73ac3b4e44fd44fcde293714e2f1b931e`. ([#2234](https://github.com/stickerdaniel/saas-starter/pull/2234))

## 0.4.1 (2026-12-23)

### Bug Fixes

- A new project holds each agent skill once, and `.claude/skills` links to it. ([#2050](https://github.com/stickerdaniel/saas-starter/pull/2050))
- The default template revision is `bbe1c5fec4b385c8a1006c3072b3b67b02f62560`. ([#2053](https://github.com/stickerdaniel/saas-starter/pull/2053))


## 0.4.0 (2026-12-17)

### Features

- `--without <set>` leaves out any set that `templateProfiles` of the template offers. ([#1985](https://github.com/stickerdaniel/saas-starter/pull/1985))
- The default template revision is `ef7afab5872304bb7f4cc86f6109a1823870d697`. ([#1997](https://github.com/stickerdaniel/saas-starter/pull/1997))

### Bug Fixes

- Developers now see the infra install command with --skip-install in projects with infra. ([#1986](https://github.com/stickerdaniel/saas-starter/pull/1986))
- The CLI depends on tar 8.1.7. ([#1991](https://github.com/stickerdaniel/saas-starter/pull/1991))


## 0.3.3 (2026-12-12)

### Bug Fixes

- The default template revision is `fc3451d3212067b07fb3d5bce023cc35e8b683a9`. ([#1982](https://github.com/stickerdaniel/saas-starter/pull/1982))


## 0.3.2

- The CLI requires Bun 1.4.0 or newer and names that version in its refusal. A project created with an older Bun failed `bun run build` with `Cannot find module '#lib/i18n/languages.js'`.
- The default template revision is `956dea278e1a081f08a88ee30bf3916d0df5551a`. Its `package.json` has `engines.bun` at `>=1.4.0`.
- The CLI depends on tar 8.0.5. tar below 8.0.2 is affected by GHSA-7c32-79xj-j3jp.

## 0.3.1

- Each legal prompt has the hint "Leave blank to use the setup default". With the default template revision, each blank operator, address or email field gets its own placeholder, and a blank company name stays empty.

## 0.3.0

- The default template revision is `b7b5b70848fae36083dd1806daa692a7448cb61e`. A new project publishes the starter docs at `/docs`.
- In an interactive run, the CLI asks whether to publish the starter docs, with yes as the default. `--with-docs` and `--without-docs` answer the question up front; `--yes` keeps the template default.
- The CLI reads `templateSetupFlags` from the template's `package.json`. A docs flag on a revision without that flag fails before the CLI writes anything, and the error names the revision.

## 0.2.1

- A new project includes the template's test suite by default. `--without-tests` leaves it out.
- `--without-tests` on a template revision without `tests` in `templateProfiles` fails before the CLI writes anything, and the error names the revision.
- The CLI refuses `--with-tests` as an unknown option.
- After a failed setup or install, the output contains the commands for a repeat, also for a project with the test suite.

## 0.2.0

- A new project leaves out the template's test suite by default. `--with-tests` keeps it.
- The CLI reads `templateProfiles` from the template's `package.json` and refuses a value that is not a list of distinct known names before it writes anything.
- A template revision without `templateProfiles` still yields its full project, and the CLI says so in one line.
- With `--skip-install`, a project without tests needs `bun install` first and `bun install --frozen-lockfile` as the check after it. The CLI prints both.
- The default template revision is `29ef7d453fd4ed170f30b176857c560347f619a3`.
