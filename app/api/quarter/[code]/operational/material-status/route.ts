import { getMaterialStatusByQuarter,isValidQuarterCode } from "../../../../../../lib/server/recon/recon";
import { handleRouteError } from "../../../../../../lib/server/recon/errors";
import { requireModuleRead } from "../../../../../../lib/server/auth/guard";
import { readScope } from "../../../../../../lib/server/auth/context";
export const runtime="nodejs";
type Context={params:Promise<{code:string}>};
export async function GET(request:Request,context:Context){const {code}=await context.params;if(!isValidQuarterCode(code))return Response.json({error:"无效的季度代码"},{status:400});try{const auth=await requireModuleRead(request,"quarterly_detail");const material=await getMaterialStatusByQuarter(code,readScope(auth,"quarterly_detail"));return Response.json({quarter:code,count:material.length,material});}catch(error){return handleRouteError(error,{})}}
