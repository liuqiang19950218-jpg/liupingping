import { randomBytes, scrypt as scryptCallback } from "node:crypto";
import { promisify } from "node:util";

const scrypt = promisify(scryptCallback);
// Same scrypt format and parameters as lib/server/auth/password.ts.
// The six-character exception is only for the explicitly approved new account.
// Normal password changes/resets continue using the existing 12-character policy.
export async function hashInitialPassword(accountId, password) {
  if (accountId === "REGION_YANCHENG" && password !== "123456") {
    throw new Error("盐城首次初始化必须使用指定初始密码");
  }
  if (password.length > 1024 || (password.length < 12 &&
      !(accountId === "REGION_YANCHENG" && password === "123456"))) {
    throw new Error("密码长度必须为12至1024个字符；盐城首次初始化按指定初始密码执行");
  }
  const salt = randomBytes(16);
  const key = await scrypt(password, salt, 64, { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
  const hash = `scrypt$16384$8$1$${salt.toString("base64url")}$${key.toString("base64url")}`;
  key.fill(0);
  return hash;
}
