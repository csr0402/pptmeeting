// 呼叫 LibreOffice headless 把 .pptx 轉成 PDF
import { execFile } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import config from '../config.js';

/** 把 inputPath 轉成 PDF，回傳 PDF 路徑（同資料夾、同主檔名） */
export async function convertToPdf(inputPath) {
  const outDir = path.dirname(inputPath);
  // 每次轉檔用獨立的使用者設定檔，避免同時轉兩份時互相鎖住
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), 'lo-profile-'));
  try {
    await new Promise((resolve, reject) => {
      execFile(config.sofficePath, [
        `-env:UserInstallation=${pathToFileURL(profile).href}`,
        '--headless', '--norestore', '--convert-to', 'pdf', '--outdir', outDir, inputPath,
      ], { timeout: config.convertTimeoutMs, windowsHide: true }, (err, stdout, stderr) => {
        if (err?.code === 'ENOENT') reject(new Error(`找不到 LibreOffice：${config.sofficePath}（請修改 config.js）`));
        else if (err) reject(new Error(err.killed ? '轉檔逾時' : `轉檔失敗：${stderr || err.message}`));
        else resolve();
      });
    });
  } finally {
    await fs.rm(profile, { recursive: true, force: true }).catch(() => {});
  }
  const pdfPath = path.join(outDir, path.parse(inputPath).name + '.pdf');
  await fs.access(pdfPath).catch(() => { throw new Error('轉檔失敗：沒有產生 PDF'); });
  return pdfPath;
}
