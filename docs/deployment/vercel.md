# Vercel

Connect your repo to [Vercel](https://vercel.com) and set the project's Root Directory to `apps/web`, where `apps/web/vercel.json` names the build command. Set the required Vercel and Convex preview variables listed in the [environment variable matrix](../reference/environment.md).

- Vercel: Project Settings > Environment Variables
- Convex: Project settings > Default Environment Variables, with only Preview/Development checked (not Production)

Push a branch and Vercel creates a preview deployment with its own Convex preview backend.
