import type { AuthContext } from "../../../lib/server/auth/context";
import { readAuthContext } from "../../../lib/server/auth/accounts";

export type SessionUser = AuthContext;
export async function readSession(cookieHeader: string | null): Promise<SessionUser | null> { return readAuthContext(cookieHeader); }
