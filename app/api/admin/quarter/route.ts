import { requireAuth } from "../../../../lib/server/auth/guard";
import { handleRouteError } from "../../../../lib/server/recon/errors";

// The V3 UI uses PostgreSQL routes. This legacy D1/snapshot endpoint has no
// account ownership model; keep the URL explicit and prevent old clients writing.
async function retired(request: Request) {
  try {
    await requireAuth(request);
    return Response.json({ error: "旧数据接口已停用，请使用 V3 对账接口", code: "LEGACY_ENDPOINT_RETIRED" }, { status: 410, headers: { "Cache-Control": "no-store" } });
  } catch (error) { return handleRouteError(error, {}); }
}
export async function GET(request: Request) { return retired(request); }
export async function POST(request: Request) { return retired(request); }
export async function PUT(request: Request) { return retired(request); }
export async function PATCH(request: Request) { return retired(request); }
export async function DELETE(request: Request) { return retired(request); }
export async function HEAD(request: Request) { return retired(request); }
export async function OPTIONS(request: Request) { return retired(request); }
