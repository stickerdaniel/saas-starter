# Changelog fragments

A `feat`, `fix` or breaking (`type!:`) pull request that changes `packages/create-saas-starter` adds one file here named `<PR number>.<type>.md`, where `<type>` is `feat`, `fix` or `breaking`. It holds one user-facing sentence of at most 90 characters, ending in a newline, without a PR link.

The workflow [release-pr-create-saas-starter.yml](../../../.github/workflows/release-pr-create-saas-starter.yml) keeps one release PR open that sets the version in `package.json` and `bun.lock` and folds every fragment into [CHANGELOG.md](../CHANGELOG.md). Its required checks start when a person closes and reopens it. Merging it runs [create-saas-starter.yml](../../../.github/workflows/create-saas-starter.yml), which publishes to npm and creates the GitHub release.

That run stops before npm when a fragment is left here. Move the sentence of the fragment into the section of the unpublished version in [CHANGELOG.md](../CHANGELOG.md), delete the fragment and merge that first. The next release PR would skip the version.
