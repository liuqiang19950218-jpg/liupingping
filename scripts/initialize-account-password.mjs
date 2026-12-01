// One-time, idempotent account-password initialization.  Password is accepted
// only through stdin and never printed, logged, or stored in a shell command.
import { createHash, randomBytes, scrypt as scryptCallback } from "node:crypto";
import { promisify } from "node:util";
import { Client } from "pg";

const accountId = String(process.env.RECON_ACCOUNT_ID ?? "").trim().toUpperCase();
const valid = new Set(["REGION_ANHUI","REGION_NANJING","REGION_NANTONG","REGION_SUZHOU","REGION_WUXI","REGION_BLOOD_STATION","REGION_LIANYUNGANG","REGION_SUQIAN","REGION_HUAIAN","REGION_YANGZHOU","REGION_CHANGZHOU","REGION_ZHENJIANG","REGION_TAIZHOU","REGION_XUZHOU","ADMIN"]);
if (!process.env.DATABASE_URL || !valid.has(accountId)) throw new Error("需要 DATABASE_URL 与有效的 RECON_ACCOUNT_ID");
const password = (await new Promise((resolve, reject) => { let data=""; process.stdin.setEncoding("utf8"); process.stdin.on("data", (chunk) => { data += chunk; }); process.stdin.on("end", () => resolve(data.replace(/[\r\n]+$/, ""))); process.stdin.on("error", reject); })).toString();
if (password.length < 12) throw new Error("密码至少需要 12 个字符");
const scrypt = promisify(scryptCallback);
const salt = randomBytes(16);
const key = await scrypt(password, salt, 64, { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
const hash = `scrypt$16384$8$1$${salt.toString("base64url")}$${Buffer.from(key).toString("base64url")}`;
const client = new Client({ connectionString: process.env.DATABASE_URL });
await client.connect();
try {
  const result = await client.query("UPDATE recon.auth_accounts SET password_hash=$2,password_changed_at=now(),updated_at=now() WHERE account_id=$1 AND password_hash IS NULL RETURNING account_id", [accountId, hash]);
  if (!result.rowCount) throw new Error("账号不存在或已初始化；本命令不会重置既有密码");
  await client.query("INSERT INTO recon.auth_audit_logs(actor_account_id,action,target_account_id,result,details) VALUES($1,'INITIAL_PASSWORD',$1,'success',jsonb_build_object('fingerprint',$2))", [accountId, createHash("sha256").update(hash).digest("hex")]);
} finally { await client.end(); }
