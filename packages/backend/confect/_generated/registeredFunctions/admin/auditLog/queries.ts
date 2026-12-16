import { ConvexFunctionDefinitions, RegisteredConvexFunction, type RegisteredFunctions } from "@confect/server";
import tableNames from "../../../tableNames";
import groupLayer from "../../../../admin/auditLog/queries.impl";
import rootDependencies from "../../../../dependencies";

const forward = <Ctx, Args, Returns>(handler: (ctx: Ctx, args: Args) => Promise<Returns>) => (ctx: Ctx, args: Args) => handler(ctx, args);

const definitions = ConvexFunctionDefinitions.buildForGroup<typeof import("../../../../admin/auditLog/queries.spec")["default"]>(tableNames, groupLayer, { all: rootDependencies });

/**
 * Registration tree consumed by the generated Convex entry point. Implement
 * handlers with `FunctionImpl.make` from `confect/_generated/server`. To invoke
 * a function, pass a leaf from `confect/_generated/refs` to a client or runner
 * rather than importing this tree.
 *
 * @internal
 */
export default {
["getAuditLogCount"]: RegisteredConvexFunction.register({ ...definitions["getAuditLogCount"], handler: forward(definitions["getAuditLogCount"].handler) }),
["listAuditLogs"]: RegisteredConvexFunction.register({ ...definitions["listAuditLogs"], handler: forward(definitions["listAuditLogs"].handler) }),
["resolveAuditLogLastPage"]: RegisteredConvexFunction.register({ ...definitions["resolveAuditLogLastPage"], handler: forward(definitions["resolveAuditLogLastPage"].handler) }),
["resolveAuditLogUser"]: RegisteredConvexFunction.register({ ...definitions["resolveAuditLogUser"], handler: forward(definitions["resolveAuditLogUser"].handler) }),
} as RegisteredFunctions.FromGroupSpec<typeof import("../../../../admin/auditLog/queries.spec")["default"]>;
