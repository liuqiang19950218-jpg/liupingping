import { Client } from "pg";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

export function assertApprovedIdentityConfig(candidate) {
  if (!candidate || candidate.database !== "quarterly_recon_v3_test" ||
      candidate.postgresMajor !== 16 ||
      typeof candidate.systemIdentifier !== "string" ||
      !/^[1-9][0-9]{15,19}$/.test(candidate.systemIdentifier) ||
      candidate.containerName !== "quarterly-recon-v3-test-postgres" ||
      typeof candidate.containerId !== "string" ||
      !/^[a-f0-9]{64}$/.test(candidate.containerId) ||
      candidate.network !== "quarterly-recon-v3-test-net" ||
      candidate.volume !== "quarterly-recon-v3-test-pg16-data:/var/lib/postgresql/data" ||
      candidate.publishedAddress !== "127.0.0.1" ||
      candidate.publishedPort !== "15435" || candidate.serverPort !== "5432" ||
      candidate.sshHost !== "Hermes-V3")
    throw new Error("V3 测试数据库预期实例身份配置缺失或不可信");
  return candidate;
}

const identity = assertApprovedIdentityConfig(JSON.parse(readFileSync(
  new URL("../infra/postgres/v3-test/instance-identity.json", import.meta.url), "utf8")));
const DATABASE = identity.database;
const PORT = identity.publishedPort;

// A tunnel or restored cluster can reuse the same URL. Verify the approved
// container out of band, then verify the cluster identity on the connection.
export function verifyContainerIdentity(run = execFileSync) {
  const format = "{{.Id}}|{{.Name}}|{{.HostConfig.NetworkMode}}|{{range .Mounts}}{{.Name}}:{{.Destination}}{{end}}|{{json .NetworkSettings.Ports}}";
  const command = `docker inspect --format '${format}' ${identity.containerName}`;
  const output = run("ssh", ["-o", "BatchMode=yes", "-o", "ConnectTimeout=5", identity.sshHost, command],
  { encoding: "utf8", timeout: 10000, stdio: ["ignore", "pipe", "ignore"] }).trim();
  const [id, name, network, volume, ports] = output.split("|");
  let mapped;
  try { mapped = JSON.parse(ports); } catch { throw new Error("测试容器端口身份无效"); }
  const published = mapped?.[`${identity.serverPort}/tcp`];
  if (id !== identity.containerId || name !== `/${identity.containerName}` ||
      network !== identity.network || volume !== identity.volume ||
      !Array.isArray(published) || published.length !== 1 ||
      published[0].HostIp !== identity.publishedAddress ||
      published[0].HostPort !== identity.publishedPort)
    throw new Error("测试容器身份与已审核配置不一致");
}

export function testConnectionString(name) {
  const value = process.env[name];
  if (!value) throw new Error(`${name} 未配置`);
  let url;
  try { url = new URL(value); } catch { throw new Error(`${name} 格式无效`); }
  if (!["postgres:", "postgresql:"].includes(url.protocol) ||
      url.hostname !== "127.0.0.1" || url.port !== PORT ||
      url.pathname !== `/${DATABASE}` || url.search || url.hash ||
      !url.username || !url.password) {
    throw new Error(`${name} 未指向批准的专用测试数据库端口`);
  }
  return value;
}

export async function connectVerified(name) {
  const connectionString = testConnectionString(name);
  verifyContainerIdentity();
  const client = new Client({ connectionString, connectionTimeoutMillis: 5000 });
  try {
    await client.connect();
    const result = await client.query(`SELECT current_database() AS database, current_user AS role,
      current_setting('server_version_num')::int AS version, current_setting('port') AS port,
      (pg_control_system()).system_identifier::text AS system_identifier`);
    const row = result.rows[0];
    if (row?.database !== DATABASE || Math.trunc(row.version / 10000) !== identity.postgresMajor ||
        row.port !== identity.serverPort || row.system_identifier !== identity.systemIdentifier)
      throw new Error("数据库实例身份与已审核配置不一致");
    const roleVariable = name.replace(/_DATABASE_URL$/, "_ROLE");
    if (roleVariable === name || row.role !== requiredRole(roleVariable))
      throw new Error("数据库连接角色与已审核配置不一致");
    // Check the container again to detect replacement during connection setup.
    verifyContainerIdentity();
    return { client, role: row.role };
  } catch (error) {
    await client.end().catch(() => {});
    throw error;
  }
}

export function requiredRole(name) {
  const value = process.env[name];
  if (!value || !/^[a-z_][a-z0-9_]*$/.test(value)) throw new Error(`${name} 未显式配置或格式无效`);
  return value;
}

export function quoteRole(name) { return `"${name.replaceAll('"', '""')}"`; }

export function safeFailure(error) {
  // Never print driver messages: they can contain the connection string.
  return `操作未完成；错误代码 ${error?.code ?? error?.name ?? "UNKNOWN"}`;
}
