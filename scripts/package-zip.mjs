import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");
const distDir = path.join(rootDir, "dist");
const releaseDir = path.join(rootDir, "release");

const skipBuild = process.argv.includes("--skip-build");
const EXTENSION_FOLDER_NAME = "materials-agents-extension";
const README_FILE_NAME = "安装与升级说明.txt";
const MAX_RETAINED_RELEASES = 3;

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[i] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function collectFiles(dir, baseDir) {
  const out = [];
  const entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  for (const ent of entries) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      out.push(...collectFiles(full, baseDir));
    } else if (ent.isFile()) {
      const rel = path.relative(baseDir, full).replace(/\\/g, "/");
      out.push({ rel, full });
    }
  }
  return out;
}

function dosDateTime(date = new Date()) {
  const year = Math.max(1980, date.getFullYear());
  const time =
    ((date.getHours() & 0x1f) << 11) |
    ((date.getMinutes() & 0x3f) << 5) |
    (Math.floor(date.getSeconds() / 2) & 0x1f);
  const day =
    (((year - 1980) & 0x7f) << 9) |
    (((date.getMonth() + 1) & 0x0f) << 5) |
    (date.getDate() & 0x1f);
  return { time, day };
}

function buildInstallReadmeContent(version) {
  const lines = [
    `材料数据多 Agent 上传助手 (v${version}) — 离线安装与升级说明`,
    "================================================================",
    "",
    "本压缩包结构：",
    `  - ${EXTENSION_FOLDER_NAME}/   纯净插件运行目录（仅含浏览器加载所需文件）`,
    `  - ${README_FILE_NAME}           本说明文档`,
    "",
    "【一、首次安装（Chrome / Edge 通用）】",
    `1. 将本压缩包中的「${EXTENSION_FOLDER_NAME}」文件夹解压并放到一个固定目录`,
    `   （例如：D:\\${EXTENSION_FOLDER_NAME}），安装后请勿删除或移动该文件夹。`,
    "2. 打开浏览器，在地址栏输入以下地址并按回车：",
    "   - Chrome 浏览器：chrome://extensions",
    "   - Edge 浏览器：  edge://extensions",
    "3. 打开页面右上角（或左侧）的「开发者模式」开关。",
    "4. 点击「加载已解压的扩展程序」（Edge 为「加载解压缩的扩展」），",
    `   选中第 1 步保存的「${EXTENSION_FOLDER_NAME}」文件夹即可完成安装。`,
    "",
    `   ※ 常见提示：一定要选中里面直接包含 manifest.json 的「${EXTENSION_FOLDER_NAME}」`,
    "     文件夹；不要选外层带版本号的目录，否则浏览器会提示“缺少清单文件”。",
    "",
    "【二、后续版本升级（无损保留 API Key 与历史对话）】",
    `1. 下载新版压缩包，将里面的「${EXTENSION_FOLDER_NAME}」文件夹直接覆盖到`,
    `   之前存放的同一个目录（例如：D:\\${EXTENSION_FOLDER_NAME}）。`,
    "2. 打开 chrome://extensions（或 edge://extensions），找到「材料数据多 Agent 上传助手」，",
    "   点击插件卡片右下角的「刷新（↻）」图标即可完成升级。",
    "3. 只要插件文件夹路径保持不变，之前配置的 API Key、模型参数与历史对话",
    "   都会 100% 保留，且不会产生重复图标。",
    "",
    "【三、首次使用模型配置】",
    "1. 登录目标材料数据库系统页面。",
    "2. 点击浏览器右上角插件图标（或页面右侧悬浮入口）打开助手侧栏。",
    "3. 点击助手右上角「设置（⚙）」进入设置页，填写模型接口地址（Base URL）与 API Key 即可使用。",
    ""
  ];
  // UTF-8 BOM + CRLF ensures zero mojibake in Windows Notepad
  return Buffer.from("\uFEFF" + lines.join("\r\n"), "utf8");
}

function parseReleaseSemver(fileName) {
  const m = fileName.match(/^materials-agents-tool-v(\d+)\.(\d+)\.(\d+)(?:[-.][0-9A-Za-z._-]+)?\.zip$/i);
  if (!m) return null;
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

function pruneOldReleases(dir, currentZipName, keepCount = MAX_RETAINED_RELEASES) {
  const candidates = fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((ent) => ent.isFile())
    .map((ent) => {
      const ver = parseReleaseSemver(ent.name);
      if (!ver) return null;
      const full = path.join(dir, ent.name);
      const stat = fs.statSync(full);
      return { name: ent.name, full, ver, mtimeMs: stat.mtimeMs };
    })
    .filter(Boolean)
    .sort((a, b) => {
      for (let i = 0; i < 3; i++) {
        if (b.ver[i] !== a.ver[i]) return b.ver[i] - a.ver[i];
      }
      return b.mtimeMs - a.mtimeMs;
    });

  const kept = new Set(candidates.slice(0, keepCount).map((c) => c.name));
  kept.add(currentZipName);

  const removed = [];
  for (const item of candidates) {
    if (!kept.has(item.name)) {
      fs.rmSync(item.full, { force: true });
      removed.push(item.name);
    }
  }
  return removed;
}

function buildDeflateZip(entries) {
  const { time, day } = dosDateTime();
  const prepared = [];
  let localTotal = 0;
  let cdTotal = 0;
  let rawTotal = 0;

  for (const f of entries) {
    const raw = f.raw ?? fs.readFileSync(f.full);
    rawTotal += raw.length;
    const isAlreadyCompressed = /\.(?:png|jpe?g|webp|gif|zip|gz)$/i.test(f.rel);
    const deflated = isAlreadyCompressed ? raw : zlib.deflateRawSync(raw, { level: 9 });
    const useDeflate = !isAlreadyCompressed && deflated.length < raw.length;
    const payload = useDeflate ? deflated : raw;
    const method = useDeflate ? 8 : 0;
    const nameBuf = Buffer.from(f.rel, "utf8");
    const sum = crc32(raw);

    prepared.push({
      rel: f.rel,
      nameBuf,
      payload,
      rawLen: raw.length,
      method,
      crc: sum,
      offset: localTotal
    });
    localTotal += 30 + nameBuf.length + payload.length;
    cdTotal += 46 + nameBuf.length;
  }

  const out = Buffer.alloc(localTotal + cdTotal + 22);
  let pos = 0;

  for (const item of prepared) {
    out.writeUInt32LE(0x04034b50, pos);
    out.writeUInt16LE(20, pos + 4);
    out.writeUInt16LE(0x0800, pos + 6); // UTF-8
    out.writeUInt16LE(item.method, pos + 8);
    out.writeUInt16LE(time, pos + 10);
    out.writeUInt16LE(day, pos + 12);
    out.writeUInt32LE(item.crc, pos + 14);
    out.writeUInt32LE(item.payload.length, pos + 18);
    out.writeUInt32LE(item.rawLen, pos + 22);
    out.writeUInt16LE(item.nameBuf.length, pos + 26);
    out.writeUInt16LE(0, pos + 28);
    pos += 30;
    item.nameBuf.copy(out, pos);
    pos += item.nameBuf.length;
    item.payload.copy(out, pos);
    pos += item.payload.length;
  }

  const cdStart = pos;
  for (const item of prepared) {
    out.writeUInt32LE(0x02014b50, pos);
    out.writeUInt16LE(20, pos + 4);
    out.writeUInt16LE(20, pos + 6);
    out.writeUInt16LE(0x0800, pos + 8);
    out.writeUInt16LE(item.method, pos + 10);
    out.writeUInt16LE(time, pos + 12);
    out.writeUInt16LE(day, pos + 14);
    out.writeUInt32LE(item.crc, pos + 16);
    out.writeUInt32LE(item.payload.length, pos + 20);
    out.writeUInt32LE(item.rawLen, pos + 24);
    out.writeUInt16LE(item.nameBuf.length, pos + 28);
    out.writeUInt16LE(0, pos + 30);
    out.writeUInt16LE(0, pos + 32);
    out.writeUInt16LE(0, pos + 34);
    out.writeUInt16LE(0, pos + 36);
    out.writeUInt32LE(0, pos + 38);
    out.writeUInt32LE(item.offset, pos + 42);
    pos += 46;
    item.nameBuf.copy(out, pos);
    pos += item.nameBuf.length;
  }

  out.writeUInt32LE(0x06054b50, pos);
  out.writeUInt16LE(0, pos + 4);
  out.writeUInt16LE(0, pos + 6);
  out.writeUInt16LE(prepared.length, pos + 8);
  out.writeUInt16LE(prepared.length, pos + 10);
  out.writeUInt32LE(cdTotal, pos + 12);
  out.writeUInt32LE(cdStart, pos + 16);
  out.writeUInt16LE(0, pos + 20);

  return { zipBuffer: out, rawTotal };
}

function main() {
  if (!skipBuild || !fs.existsSync(path.join(distDir, "manifest.json"))) {
    console.log("[package] Building production dist/ bundle...");
    const res = spawnSync(process.execPath, [path.join(__dirname, "build.mjs")], {
      cwd: rootDir,
      stdio: "inherit"
    });
    if (res.status !== 0) {
      process.exit(res.status || 1);
    }
  }

  const manifest = JSON.parse(fs.readFileSync(path.join(distDir, "manifest.json"), "utf8"));
  const version = String(manifest.version || "1.0.0").replace(/[^0-9A-Za-z._-]/g, "");
  const distFiles = collectFiles(distDir, distDir);
  if (distFiles.length === 0) {
    console.error("[package] dist/ is empty!");
    process.exit(1);
  }

  const zipEntries = [
    ...distFiles.map((f) => ({
      rel: `${EXTENSION_FOLDER_NAME}/${f.rel}`,
      full: f.full
    })),
    {
      rel: README_FILE_NAME,
      raw: buildInstallReadmeContent(version)
    }
  ];

  fs.mkdirSync(releaseDir, { recursive: true });
  const zipName = `materials-agents-tool-v${version}.zip`;
  const zipPath = path.join(releaseDir, zipName);
  const { zipBuffer, rawTotal } = buildDeflateZip(zipEntries);
  fs.writeFileSync(zipPath, zipBuffer);

  const pruned = pruneOldReleases(releaseDir, zipName, MAX_RETAINED_RELEASES);

  console.log(
    `[package] Done! ${zipPath} (${zipEntries.length} files = ${distFiles.length} extension files in ${EXTENSION_FOLDER_NAME}/ + ${README_FILE_NAME}, ${(rawTotal / 1024).toFixed(1)} KB raw -> ${(zipBuffer.length / 1024).toFixed(1)} KB zip)`
  );
  if (pruned.length > 0) {
    console.log(`[package] Pruned ${pruned.length} old release archive(s) (keeping latest ${MAX_RETAINED_RELEASES}): ${pruned.join(", ")}`);
  }
}

main();
