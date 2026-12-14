import { ApiError } from "../recon/errors";
import { canReadModule, type AuthContext, type BusinessModule } from "./context";
import { readAuthContext } from "./accounts";
import { expectedRequestOrigin } from "./public-origin";

export async function requireAuth(request: Request): Promise<AuthContext> { const context=await readAuthContext(request.headers.get("cookie")); if(!context) throw new ApiError(401,"UNAUTHENTICATED","请先登录或重新登录"); return context; }
export async function requireModuleRead(request: Request,module: BusinessModule): Promise<AuthContext> { const context=await requireAuth(request); if(!canReadModule(context,module)) throw new ApiError(403,"FORBIDDEN","当前账号无权访问该功能"); return context; }
export async function requireAdmin(request: Request): Promise<AuthContext> { const context=await requireAuth(request); if(context.accountType!=="ADMIN_ACCOUNT") throw new ApiError(403,"FORBIDDEN","仅管理员可以访问该功能"); return context; }
export async function requireWriteAccess(request: Request): Promise<AuthContext> { const auth = await requireAuth(request); requireSameOrigin(request); return auth; }
export function requireSameOrigin(request: Request) { const origin=request.headers.get("origin"); let expected: string; try { expected=expectedRequestOrigin(request); } catch { throw new ApiError(403,"CSRF_REJECTED","跨站请求已拒绝"); } if(request.headers.get("sec-fetch-site") === "cross-site" || (origin && origin!==expected)) throw new ApiError(403,"CSRF_REJECTED","跨站请求已拒绝"); }
