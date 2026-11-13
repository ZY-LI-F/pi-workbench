import { createHash, timingSafeEqual } from "node:crypto";
import { readFile } from "node:fs/promises";
import ssh2 from "ssh2";

export function matchesHostKey(key, fingerprint) {
  if (!/^SHA256:[A-Za-z0-9+/]{43}$/u.test(fingerprint)) throw new Error("必须提供经腾讯云终端核实的 SHA256 SSH 主机指纹");
  const expected = Buffer.from(fingerprint.slice(7), "base64");
  const actual = createHash("sha256").update(key).digest();
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

export async function withVerifiedSsh({ host, user, port = 22, fingerprint, key }, operation) {
  if (!host || !user || !key) throw new Error("必须提供服务器、SSH 用户和本机密钥文件路径");
  const client = new ssh2.Client();
  const privateKey = await readFile(key);
  try {
    await new Promise((resolve, reject) => {
      client.once("ready", resolve).on("error", reject).connect({
        host, port, username: user, privateKey, readyTimeout: 20_000,
        algorithms: { serverHostKey: ["ssh-ed25519"] },
        hostVerifier: (candidate) => matchesHostKey(candidate, fingerprint),
      });
    });
    return await operation(client);
  } finally { client.end(); }
}

export function execRemote(client, command) {
  return new Promise((resolve, reject) => {
    client.exec(command, (error, stream) => {
      if (error) { reject(error); return; }
      let stdout = "", stderr = "";
      stream.on("data", (data) => { stdout += data.toString(); });
      stream.stderr.on("data", (data) => { stderr += data.toString(); });
      stream.on("error", reject);
      stream.on("close", (code) => code === 0 ? resolve({ stdout, stderr }) : reject(new Error(`远端命令失败 (${code})：${stderr || stdout}`)));
    });
  });
}
