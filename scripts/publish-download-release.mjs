import { parseArgs } from "node:util";
import { randomUUID } from "node:crypto";
import { join, posix, resolve } from "node:path";
import { execRemote, withVerifiedSsh } from "./lib/verified-ssh.mjs";
import { downloadInventory } from "./lib/download-inventory.mjs";

const { values } = parseArgs({ options: { source: { type: "string" }, host: { type: "string" }, user: { type: "string" },
  key: { type: "string" }, fingerprint: { type: "string" }, "dry-run": { type: "boolean", default: false } } });
if (!values.source) throw new Error("必须指定经过 release:prepare 生成的 --source 目录");
const source = resolve(values.source);
const manifest = await downloadInventory(source);
const { files } = manifest;
const inventory = JSON.stringify(manifest);
if (values["dry-run"]) { console.log(JSON.stringify({ version: manifest.version, files: files.length, bytes: inventory.length, remoteRoot: "/srv/stella-download" })); }
else await withVerifiedSsh(values, async (client) => {
  const sftp = await new Promise((resolve, reject) => client.sftp((error, channel) => error ? reject(error) : resolve(channel)));
  const token = randomUUID();
  const stage = `/srv/stella-download/.incoming/${token}`;
  const mkdir = (path) => new Promise((resolve, reject) => sftp.mkdir(path, { mode: 0o755 }, (error) => error ? reject(error) : resolve()));
  // Root and .incoming are provisioned by the administrator, not silently created in an arbitrary location.
  await mkdir(stage);
  const directories = new Set([stage]);
  for (const file of files) {
    const destination = `${stage}/${file.path}`;
    const parts = posix.dirname(destination).slice(stage.length + 1).split("/").filter(Boolean);
    let directory = stage;
    for (const part of parts) { directory += `/${part}`; if (!directories.has(directory)) { await mkdir(directory); directories.add(directory); } }
    await new Promise((resolve, reject) => sftp.fastPut(join(source, file.path), destination, { mode: 0o644 }, (error) => error ? reject(error) : resolve()));
  }
  await new Promise((resolve, reject) => {
    const stream = sftp.createWriteStream(`${stage}/release-inventory.json`, { flags: "wx", mode: 0o644 });
    stream.on("error", reject).on("close", resolve); stream.end(inventory);
  });
  // The administrator installs this verifier; neither a remote shell nor uploaded JS is used as a release hook.
  const result = await execRemote(client, `python3 /usr/local/lib/stella-download/activate-release.py ${token}`);
  console.log(result.stdout);
});
