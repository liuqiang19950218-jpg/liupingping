import { listAccountSessions, revokeAccountSession } from "../../../../../../lib/server/auth/accounts";
import { requireAdmin, requireSameOrigin } from "../../../../../../lib/server/auth/guard";
import { handleRouteError } from "../../../../../../lib/server/recon/errors";
export const runtime="nodejs";
type Context={params:Promise<{accountId:string}>};
export async function GET(request:Request,context:Context){try{await requireAdmin(request);const {accountId}=await context.params;return Response.json({sessions:await listAccountSessions(accountId)});}catch(error){return handleRouteError(error,{});}}
export async function DELETE(request:Request,context:Context){try{const admin=await requireAdmin(request);requireSameOrigin(request);const sessionId=new URL(request.url).searchParams.get("sessionId");if(!sessionId)return Response.json({error:"缺少会话标识",code:"INVALID_INPUT"},{status:400});const {accountId}=await context.params;await revokeAccountSession(accountId,sessionId,admin);return Response.json({ok:true});}catch(error){return handleRouteError(error,{});}}
