import { requireWriteAccess } from "../../../../../lib/server/auth/guard";
import {
  getMaterialStatusByQuarter,
  isValidQuarterCode,
} from "../../../../../lib/server/recon/recon";
import { upsertQuarterMaterial } from "../../../../../lib/server/recon/write";
import { handleRouteError, readJsonBody } from "../../../../../lib/server/recon/errors";
import { requireModuleRead } from "../../../../../lib/server/auth/guard";
import { readScope } from "../../../../../lib/server/auth/context";

export const runtime = "nodejs";

const corsHeaders = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
  "access-control-allow-headers": "content-type",
};

type RouteContext = { params: Promise<{ code: string }> };

export async function GET(request: Request, context: RouteContext) {
  const { code } = await context.params;
  if (!isValidQuarterCode(code)) {
    return Response.json({ error: "无效的季度代码" }, { status: 400, headers: corsHeaders });
  }
  try {
    const auth=await requireModuleRead(request,"quarterly_detail");
    const items = await getMaterialStatusByQuarter(code,readScope(auth,"quarterly_detail"));
    return Response.json({ quarter: code, count: items.length, material: items }, { headers: corsHeaders });
  } catch (error) { return handleRouteError(error,corsHeaders); }
}

export async function PUT(request: Request, context: RouteContext) {
  const { code } = await context.params;
  if (!isValidQuarterCode(code)) {
    return Response.json(
      { error: "无效的季度代码", code: "INVALID_INPUT" },
      { status: 400, headers: corsHeaders },
    );
  }
  try {
    const body = await readJsonBody(request);
    const material = await upsertQuarterMaterial(await requireWriteAccess(request), code, body);
    return Response.json({ quarter: code, material }, { headers: corsHeaders });
  } catch (error) {
    return handleRouteError(error, corsHeaders);
  }
}

export function OPTIONS() {
  return new Response(null, { status: 204, headers: corsHeaders });
}
