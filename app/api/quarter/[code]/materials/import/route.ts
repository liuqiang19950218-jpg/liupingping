import { requireAdmin, requireSameOrigin } from "../../../../../../lib/server/auth/guard";
import { importQuarterMaterials } from "../../../../../../lib/server/recon/materials-import";
import { handleRouteError, readJsonBody, invalidInput } from "../../../../../../lib/server/recon/errors";

export const runtime = "nodejs";

const corsHeaders = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "POST, OPTIONS",
  "access-control-allow-headers": "content-type",
};

type RouteContext = { params: Promise<{ code: string }> };

// POST /api/quarter/[code]/materials/import
// Body: { sourceFileName, headers, rows } — structured rows parsed by the
// browser XLSX flow. Server-scoped: the quarter is resolved by the server from
// [code]; the client never supplies a quarter UUID.
// Writes recon.material_status (SPD-A). Never touches spd_dashboard_rows.
export async function POST(request: Request, context: RouteContext) {
  try { await requireAdmin(request); requireSameOrigin(request); } catch (error) { return handleRouteError(error, {}); }

  const { code } = await context.params;
  try {
    const body = await readJsonBody(request);
    const sourceFileName = typeof body.sourceFileName === "string" ? body.sourceFileName : "";
    const headers = Array.isArray(body.headers) ? body.headers.map((h) => String(h)) : [];
    const rows = Array.isArray(body.rows) ? (body.rows as unknown[][]) : [];
    if (!headers.length || !rows.length) {
      throw invalidInput("请求体必须包含非空 headers 和 rows");
    }
    const result = await importQuarterMaterials(await requireAdmin(request), code, { sourceFileName, headers, rows });
    return Response.json(result, { status: 201, headers: corsHeaders });
  } catch (error) {
    return handleRouteError(error, corsHeaders);
  }
}

export function OPTIONS() {
  return new Response(null, { status: 204, headers: corsHeaders });
}
