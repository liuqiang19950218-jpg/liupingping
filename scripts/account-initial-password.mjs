import { randomBytes, scrypt as scryptCallback } from "node:crypto";
import { promisify } from "node:util";

const scrypt = promisify(scryptCallback);
// Same scrypt format and parameters as lib/server/auth/password.ts.
export async function hashInitialPassword(accountId, password) {
  if (password.length < 6 || password.length > 1024) {
    throw new Error("初始化密码长度必须为6至1024个字符");
  }
  const salt = randomBytes(16);
  const key = await scrypt(password, salt, 64, { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
  const hash = `scrypt$16384$8$1$${salt.toString("base64url")}$${key.toString("base64url")}`;
  key.fill(0);
  return hash;
}
