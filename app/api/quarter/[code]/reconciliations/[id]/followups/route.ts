import { requireReconciliationRead } from "../../../../../../../lib/server/auth/read-policy";
import { readScope } from "../../../../../../../lib/server/auth/context";
import { requireModuleRead } from "../../../../../../../lib/server/auth/guard";
import { requireWriteAccess } from "../../../../../../../lib/server/auth/guard";
import {
  getFollowups,
  isValidQuarterCode,
  isValidUuid,
} from "../../../../../../../lib/server/recon/recon";
import {
  createFollowup,
  updateFollowup,
  deleteFollowup,
} from "../../../../../../../lib/server/recon/write";
import { handleRouteError, readJsonBody } from "../../../../../../../lib/server/recon/errors";

export const runtime = "nodejs";

const corsHeaders = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
  "access-control-allow-headers": "content-type",
};

type RouteContext = { params: Promise<{ code: string; id: string }> };

export async function GET(request: Request, context: RouteContext) {
  const { code, id } = await context.params;
  if (!isValidQuarterCode(code) || !isValidUuid(id)) {
    return Response.json({ error: "无效的季度或对账记录标识" }, { status: 400, headers: corsHeaders });
  }
  try {
    const auth = await requireModuleRead(request, "quarterly_detail");
    await requireReconciliationRead(auth, code, id);
    const items = await getFollowups(id, readScope(auth, "quarterly_detail"));
    return Response.json({ quarter: code, reconciliationId: id, followups: items }, { headers: corsHeaders });
  } catch (error) {
    return handleRouteError(error, corsHeaders);
  }
}

export async function POST(request: Request, context: RouteContext) {
  const { code, id } = await context.params;
  if (!isValidQuarterCode(code) || !isValidUuid(id)) {
    return Response.json(
      { error: "无效的季度或对账记录标识", code: "INVALID_INPUT" },
      { status: 400, headers: corsHeaders },
    );
  }
  try {
    const body = await readJsonBody(request);
    const followup = await createFollowup(await requireWriteAccess(request), code, id, body);
    return Response.json({ quarter: code, reconciliationId: id, followup }, { status: 201, headers: corsHeaders });
  } catch (error) {
    return handleRouteError(error, corsHeaders);
  }
}

export async function PATCH(request: Request, context: RouteContext) {
  const { code, id } = await context.params;
  if (!isValidQuarterCode(code) || !isValidUuid(id)) {
    return Response.json(
      { error: "无效的季度或对账记录标识", code: "INVALID_INPUT" },
      { status: 400, headers: corsHeaders },
    );
  }
  try {
    const body = await readJsonBody(request);
    const followup = await updateFollowup(await requireWriteAccess(request), code, id, body);
    return Response.json({ quarter: code, reconciliationId: id, followup }, { headers: corsHeaders });
  } catch (error) {
    return handleRouteError(error, corsHeaders);
  }
}

export async function DELETE(request: Request, context: RouteContext) {
  const { code, id } = await context.params;
  if (!isValidQuarterCode(code) || !isValidUuid(id)) {
    return Response.json(
      { error: "无效的季度或对账记录标识", code: "INVALID_INPUT" },
      { status: 400, headers: corsHeaders },
    );
  }
  try {
    const result = await deleteFollowup(await requireWriteAccess(request), code, id);
    return Response.json(result, { headers: corsHeaders });
  } catch (error) {
    return handleRouteError(error, corsHeaders);
  }
}

export function OPTIONS() {
  return new Response(null, { status: 204, headers: corsHeaders });
}
