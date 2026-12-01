import { setAccountPassword } from "../../../../../../lib/server/auth/accounts";
import { requireAdmin, requireSameOrigin } from "../../../../../../lib/server/auth/guard";
import { handleRouteError, readJsonBody } from "../../../../../../lib/server/recon/errors";
export const runtime="nodejs";
type Context={params:Promise<{accountId:string}>};
export async function POST(request:Request,context:Context){try{const admin=await requireAdmin(request);requireSameOrigin(request);const body=await readJsonBody(request);if(typeof body.password!=="string") return Response.json({error:"密码格式无效",code:"INVALID_INPUT"},{status:400});const {accountId}=await context.params;await setAccountPassword(accountId,body.password,admin);return Response.json({ok:true});}catch(error){return handleRouteError(error,{});}}
