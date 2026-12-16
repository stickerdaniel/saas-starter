import { componentsGeneric } from "convex/server";

/**
 * Map from installed component names to their typed `ComponentApi` function
 * references.
 *
 * @category models
 */
export type Components = {
  "agent": import("@convex-dev/agent/_generated/component.js").ComponentApi<"agent">;
  "autumn": import("@useautumn/convex/_generated/component.js").ComponentApi<"autumn">;
  "betterAuth": import("../../convex-components/betterAuth/_generated/component.js").ComponentApi<"betterAuth">;
  "convexFilesControl": import("@gilhrpenner/convex-files-control/_generated/component.js").ComponentApi<"convexFilesControl">;
  "rateLimiter": import("@convex-dev/rate-limiter/_generated/component.js").ComponentApi<"rateLimiter">;
  "resend": import("@convex-dev/resend/_generated/component.js").ComponentApi<"resend">;
};

/**
 * Function references for the components installed with `app.use` in
 * `convex/convex.config.ts`. Select a component by its installed name, then pass a
 * reference to a Convex component API or native context.
 *
 * **Details**
 *
 * The registry is available before Convex code generation. Reading a reference
 * does not invoke the component function.
 *
 * @category references
 */
export const components: Components = componentsGeneric() as any;
