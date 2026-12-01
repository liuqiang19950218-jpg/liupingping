import { createHash, randomBytes, scrypt as scryptCallback, timingSafeEqual } from "node:crypto";

const KEY_LENGTH = 64;
const COST = 16384;
const BLOCK_SIZE = 8;
const PARALLELIZATION = 1;

function derive(password: string, salt: Buffer, length: number) {
  return new Promise<Buffer>((resolve, reject) => scryptCallback(password, salt, length, { N: COST, r: BLOCK_SIZE, p: PARALLELIZATION, maxmem: 64 * 1024 * 1024 }, (error, key) => error ? reject(error) : resolve(key)));
}

export async function hashPassword(password: string): Promise<string> {
  if (password.length < 12 || password.length > 1024) throw new Error("密码长度必须为 12 至 1024 个字符");
  const salt = randomBytes(16);
  const key = await derive(password, salt, KEY_LENGTH);
  return `scrypt$${COST}$${BLOCK_SIZE}$${PARALLELIZATION}$${salt.toString("base64url")}$${key.toString("base64url")}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [algorithm, cost, blockSize, parallelization, saltText, keyText] = stored.split("$");
  if (algorithm !== "scrypt" || !cost || !blockSize || !parallelization || !saltText || !keyText) return false;
  const expected = Buffer.from(keyText, "base64url");
  if (password.length > 1024 || stored.split("$").length !== 6 || expected.length !== KEY_LENGTH || Buffer.from(saltText, "base64url").length !== 16) return false;
  if (Number(cost) !== COST || Number(blockSize) !== BLOCK_SIZE || Number(parallelization) !== PARALLELIZATION) return false;
  const actual = await derive(password, Buffer.from(saltText, "base64url"), expected.length);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

export function newOpaqueToken() { return randomBytes(32).toString("base64url"); }
export function tokenHash(value: string) { return createHash("sha256").update(value).digest("hex"); }
