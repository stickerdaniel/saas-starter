# Receive starter updates

Create your project with the CLI ([Quick Start](getting-started.md#quick-start)). The project is a content copy with its own history and visibility. The CLI creates a directory without a Git repository, so initialize, commit, and publish it yourself first. Run `bun run prepare` between `git init` and the first commit, it turns on the [pre-commit hook](development.md#pre-commit-hooks). The copy shares no Git ancestor with this repository, so an ordinary merge or rebase has no common base to work from. The CLI records the template commit it started from as `forkPoint` in `.upstream-sync.json`, and the first upstream sync lists the starter commits after it.

A project that already exists as a shared-history clone or a GitHub fork keeps its model:

- **Shared-history clone**: keeps this repository as `upstream` and pushes to your own `origin`, so `git merge upstream/main` can bring later changes in. Your repository carries the full starter history and has no GitHub "Sync fork" relationship.
- **GitHub fork**: keeps the full history in this repository's fork network. A fork of this public repository stays public, cannot change its visibility on its own, and shares pushed commits with the whole network. When upstream changes conflict with yours, GitHub's "Sync fork" offers a pull request and `gh repo sync` stops; its `--force` flag would discard your commits, so resolve conflicts by merging `upstream/main` locally or through that pull request.

Every model takes later changes through the [upstream-sync skill](../.agents/skills/upstream-sync/SKILL.md), started with `bun run upstream:sync` and `bun run upstream:changes`. It reviews each upstream commit by intent and adapts it to what your product changed. A merge into a clone or fork moves the bytes, and the skill still reviews every commit that merge brought in.

`bun run setup` deletes the maintainer CLI (`packages/create-saas-starter`, `.github/workflows/create-saas-starter.yml` and the `scripts/create-saas-starter*.test.ts` tests) and rebrands files including the README, so review every upstream merge into a clone or fork deliberately. Keep your values in rebranded files, check that the merged README gained no `template-only` sections, and resolve modify/delete conflicts by keeping setup's deletions:

```bash
git rm -r --ignore-unmatch packages/create-saas-starter .github/workflows/create-saas-starter.yml 'scripts/create-saas-starter*.test.ts'
```

A project created with `--without-tests` records the omitted `tests` path set in `.upstream-sync.json`. The upstream-sync skill lists an upstream commit that changes only test files as `(omitted-only)`. Leave test files out when you port any upstream commit.

A project that deleted whole parts of the starter, such as the backend, lists their folders and files in `omittedPaths` in `.upstream-sync.json`, for example: `"omittedPaths": ["packages/backend/", "packages/emails/"]`. The skill lists a commit that changes only those paths as `(omitted-only)` too. Listing stops with a message when an entry matches no starter path, or when the project still has a file under that entry.

## Send fixes back upstream

Template code and product code share one tree. `bun run upstream:report` measures which of your changes came from template code, so a fix found in one product can reach the others. The [upstream-report skill](../.agents/skills/upstream-report/SKILL.md) explains how to read the report and file the fix against this repository.
