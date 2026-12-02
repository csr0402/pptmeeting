// 解析 .pptx：每頁的影片（之後加轉場），產生規格書第 7 節的 meta.json
import JSZip from 'jszip';
import { XMLParser } from 'fast-xml-parser';
import fs from 'node:fs/promises';
import path from 'node:path';

const ARRAYS = new Set(['p:sldId', 'Relationship', 'p:pic', 'p:grpSp', 'mc:AlternateContent', 'p:ext']);
const parser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '@', isArray: (name) => ARRAYS.has(name) });

const readXml = async (zip, file) => parser.parse(await zip.file(file).async('string'));
const num = (v) => Number(v) || 0;
const round = (v) => Math.round(v * 10000) / 10000;

/** 讀 xxx.xml 的 _rels，回傳 { rId: { target(zip 內路徑或外部網址), external } } */
async function readRels(zip, partPath) {
  const relsPath = path.posix.join(path.posix.dirname(partPath), '_rels', path.posix.basename(partPath) + '.rels');
  if (!zip.file(relsPath)) return {};
  const rels = {};
  for (const r of (await readXml(zip, relsPath)).Relationships?.Relationship ?? []) {
    const external = r['@TargetMode'] === 'External';
    rels[r['@Id']] = {
      external,
      target: external ? r['@Target'] : path.posix.join(path.posix.dirname(partPath), r['@Target']),
    };
  }
  return rels;
}

/**
 * 在 spTree 裡遞迴找出所有 p:pic，回傳 { pic, x, y, w, h }（EMU，已套用群組變形）。
 * toParent 把子座標轉成投影片座標。
 */
function findPics(tree, toParent = (r) => r, out = []) {
  for (const pic of tree['p:pic'] ?? []) {
    const xf = pic['p:spPr']?.['a:xfrm'];
    if (!xf) continue;
    out.push({ pic, ...toParent({ x: num(xf['a:off']?.['@x']), y: num(xf['a:off']?.['@y']), w: num(xf['a:ext']?.['@cx']), h: num(xf['a:ext']?.['@cy']) }) });
  }
  for (const g of tree['p:grpSp'] ?? []) {
    const xf = g['p:grpSpPr']?.['a:xfrm'] ?? {};
    const off = xf['a:off'] ?? {}, ext = xf['a:ext'] ?? {}, chOff = xf['a:chOff'] ?? {}, chExt = xf['a:chExt'] ?? {};
    const sx = num(chExt['@cx']) ? num(ext['@cx']) / num(chExt['@cx']) : 1;
    const sy = num(chExt['@cy']) ? num(ext['@cy']) / num(chExt['@cy']) : 1;
    findPics(g, (r) => toParent({
      x: num(off['@x']) + (r.x - num(chOff['@x'])) * sx,
      y: num(off['@y']) + (r.y - num(chOff['@y'])) * sy,
      w: r.w * sx, h: r.h * sy,
    }), out);
  }
  for (const ac of tree['mc:AlternateContent'] ?? []) if (ac['mc:Choice']) findPics(ac['mc:Choice'], toParent, out);
  return out;
}

/** 從一頁投影片取出影片；內嵌檔寫到 mediaDir */
async function slideVideos(zip, slidePath, slide, sldSz, mediaDir) {
  const rels = await readRels(zip, slidePath);
  const videos = [];
  for (const { pic, x, y, w, h } of findPics(slide['p:sld']?.['p:cSld']?.['p:spTree'] ?? {})) {
    const nvPr = pic['p:nvPicPr']?.['p:nvPr'] ?? {};
    const linkId = nvPr['a:videoFile']?.['@r:link'];
    if (!linkId) continue; // 不是影片（一般圖片或音訊）
    const embedId = (nvPr['p:extLst']?.['p:ext'] ?? []).map((e) => e['p14:media']?.['@r:embed']).find(Boolean);
    const rel = (embedId && rels[embedId]) || rels[linkId];
    if (!rel) continue;

    let src;
    if (!rel.external) {
      const name = path.posix.basename(rel.target);
      await fs.writeFile(path.join(mediaDir, name), await zip.file(rel.target).async('nodebuffer'));
      src = `media/${name}`;
    } else if (/^https?:\/\//i.test(rel.target)) {
      src = rel.target; // 線上影片，播放器改用 iframe
    } else {
      console.warn(`略過連結到本機檔案的影片：${rel.target}`); // 沒包進 .pptx，伺服器拿不到
      continue;
    }
    videos.push({ src, x: round(x / sldSz.cx), y: round(y / sldSz.cy), w: round(w / sldSz.cx), h: round(h / sldSz.cy) });
  }
  return videos;
}

/** 解析 .pptx，回傳 meta：{ pages: [{ transition, videos }] }。隱藏投影片跳過（LibreOffice 匯出 PDF 時也會跳過） */
export async function parsePptx(buf, mediaDir) {
  const zip = await JSZip.loadAsync(buf);
  const presPath = 'ppt/presentation.xml';
  const pres = (await readXml(zip, presPath))['p:presentation'];
  const sz = pres['p:sldSz'];
  const sldSz = { cx: num(sz['@cx']), cy: num(sz['@cy']) };
  const rels = await readRels(zip, presPath);

  await fs.mkdir(mediaDir, { recursive: true });
  const pages = [];
  for (const id of pres['p:sldIdLst']?.['p:sldId'] ?? []) {
    const slidePath = rels[id['@r:id']].target;
    const slide = await readXml(zip, slidePath);
    if (slide['p:sld']?.['@show'] === '0') continue;
    pages.push({ transition: null, videos: await slideVideos(zip, slidePath, slide, sldSz, mediaDir) });
  }
  return { pages };
}
