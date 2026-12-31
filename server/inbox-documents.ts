import { Buffer } from "node:buffer";
import { dirname, isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import { exec, findOnPath, IS_WIN } from "./util.ts";
import { InboxError } from "./inbox-index.ts";

const MAX_SIZE = 6 * 1024 * 1024;
let reading = 0;
function pixelCount(raw: Buffer, png: boolean) {
  if (png) {
    return raw.length >= 24 && raw.toString("ascii", 12, 16) === "IHDR"
      ? raw.readUInt32BE(16) * raw.readUInt32BE(20)
      : 0;
  }
  let i = 2;
  while (i + 4 <= raw.length && raw[i] === 255) {
    while (raw[i] === 255) i++;
    if (i + 3 > raw.length) break;
    const marker = raw[i++];
    if (marker === 0xda || marker === 0xd9) break;
    const length = raw.readUInt16BE(i);
    if (length < 2 || i + length > raw.length) break;
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker) && length >= 8) {
      return raw.readUInt16BE(i + 3) * raw.readUInt16BE(i + 5);
    }
    i += length;
  }
  return 0;
}

export async function extractDocument(format: unknown, data: unknown) {
  if (
    typeof format !== "string" || !["pdf", "docx", "pptx", "xlsx", "png", "jpg", "jpeg"].includes(format) ||
    typeof data !== "string" ||
    !data || data.length > MAX_SIZE * 4 / 3 || !/^[a-z0-9+/]+={0,2}$/i.test(data)
  ) {
    throw new InboxError("请选择不超过 6 MiB 的 PDF、DOCX、PPTX、XLSX、PNG 或 JPEG 文件。");
  }
  const raw = Buffer.from(data, "base64");
  const image = ["png", "jpg", "jpeg"].includes(format);
  const magic = format === "pdf"
    ? Buffer.from("%PDF-")
    : format === "png"
    ? Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
    : image
    ? Buffer.from([255, 216, 255])
    : Buffer.from([80, 75, 3, 4]);
  if (!raw.subarray(0, magic.length).equals(magic)) {
    throw new InboxError("文件内容与格式不符。");
  }
  if (image) {
    const pixels = pixelCount(raw, format === "png");
    if (!pixels || pixels > 32000000) throw new InboxError("请使用有效的 PNG 或 JPEG 图片，最多 3200 万像素。");
  }
  if (reading >= 2) throw new InboxError("其他文档正在提取，请稍后重试。", 429);
  let native: string | undefined;
  if (Deno.build.os === "darwin" && (image || format === "pdf")) {
    const helper = join(dirname(Deno.execPath()), "OrchestratorDocuments");
    try {
      if (Deno.lstatSync(helper).isFile) native = helper;
    } catch { /* Source builds may use Poppler or Tesseract. */ }
  }
  const pdfBin = format === "pdf" && !native ? findOnPath("", "pdftotext") : null;
  const python = findOnPath("DS_WORKERS_PYTHON", IS_WIN ? "python" : "python3");
  const tesseract = image ? findOnPath("", "tesseract") : null;
  const command = native || tesseract || pdfBin || python;
  if (!command || !isAbsolute(command) || /\.(bat|cmd)$/i.test(command)) {
    throw new InboxError(
      image
        ? "图片识别需要 Tesseract 或 Python 3 和 PyMuPDF。也可粘贴文字。"
        : "未找到文档读取器，请安装 Python 3 或直接粘贴正文。",
    );
  }
  const args = native
    ? [format]
    : tesseract
    ? ["stdin", "stdout", "--tessdata-dir", fileURLToPath(new URL("./ocr-data", import.meta.url)), "-l", "chi_sim+eng"]
    : pdfBin
    ? ["-enc", "UTF-8", "-", "-"]
    : ["-I", "-B", fileURLToPath(new URL("./document_text.py", import.meta.url)), format];
  const env: Record<string, string> = { OMP_THREAD_LIMIT: "2" };
  for (const key of ["HOME", "USERPROFILE", "SystemRoot", "LOCALAPPDATA", "APPDATA", "TMP", "TEMP", "TMPDIR"]) {
    const value = Deno.env.get(key);
    if (value) env[key] = value;
  }
  reading++;
  try {
    const result = await exec(command, args, {
      env,
      clearEnv: true,
      input: raw,
      timeoutMs: native && !image ? 70000 : image ? 45000 : 15000,
      maxOutputBytes: 420000,
    });
    if (result.timedOut) throw new InboxError("提取超时，请使用较小的文档或粘贴选段。");
    if (format === "pdf" && !pdfBin && result.code === 5) {
      throw new InboxError("读取 PDF 需要本机 pdftotext、PyMuPDF 或 pypdf。也可直接粘贴文本。");
    }
    if ((!pdfBin && result.code === 4) || result.bytes.length >= 420000 || result.stdout.length > 100000) {
      throw new InboxError(
        native ? "文档过长。每次最多 250 页、12 张扫描页和 100000 字。" : "文档过长，请分成不超过 100000 字的片段。",
      );
    }
    if (result.code === 6 || (!result.code && !result.stdout.trim())) {
      throw new InboxError("没有提取到文字。扫描件请先进行文字识别。");
    }
    if (result.code !== 0) {
      throw new InboxError(
        native
          ? "无法提取内容，请检查格式和文档复制权限。"
          : image
          ? "请检查图片和本机 Tesseract 或 PyMuPDF。支持 3200 万像素以内的图片。"
          : "无法读取文档，请检查是否为加密或损坏的文件。",
      );
    }
    return { text: result.stdout.replaceAll("\f", "\n").trim() };
  } catch (e) {
    if (e instanceof InboxError) throw e;
    throw new InboxError("无法运行本机文档读取器。可以改为直接粘贴文字。");
  } finally {
    reading--;
  }
}
