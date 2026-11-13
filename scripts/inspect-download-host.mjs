import { parseArgs } from "node:util";
import { execRemote, withVerifiedSsh } from "./lib/verified-ssh.mjs";

const { values } = parseArgs({ options: { host: { type: "string" }, user: { type: "string" },
  key: { type: "string" }, fingerprint: { type: "string" } } });
await withVerifiedSsh(values, async (client) => {
  const result = await execRemote(client, "uname -sr; uname -m; id -un; df -h /; ss -ltn; command -v nginx; command -v caddy; command -v certbot; command -v python3; command -v node; true");
  console.log(result.stdout);
  if (result.stderr) console.error(result.stderr);
});
