import { updateAccount } from "../../../../../lib/server/auth/accounts";
import { requireAdmin, requireSameOrigin } from "../../../../../lib/server/auth/guard";
import { handleRouteError, readJsonBody } from "../../../../../lib/server/recon/errors";
export const runtime="nodejs";
type Context={params:Promise<{accountId:string}>};
export async function PATCH(request:Request,context:Context){try{const admin=await requireAdmin(request);requireSameOrigin(request);const body=await readJsonBody(request);const {accountId}=await context.params;const active=typeof body.active==="boolean"?body.active:undefined;const sessionLimit=typeof body.sessionLimit==="number"?body.sessionLimit:undefined;return Response.json({account:await updateAccount(accountId,active,sessionLimit,admin)});}catch(error){return handleRouteError(error,{});}}
