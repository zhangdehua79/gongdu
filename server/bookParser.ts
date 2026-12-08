import fs from 'node:fs';
import path from 'node:path';
import AdmZip from 'adm-zip';
import { extractText, getDocumentProxy } from 'unpdf';

export interface ParsedChapter {
  title: string;
  content: string;
}

export interface ParsedBook {
  title: string;
  author: string;
  sourceFormat: string;
  coverUrl: string;
  chapters: ParsedChapter[];
}

export const IMAGE_EXT_RE = /\.(png|jpe?g|gif|webp|svg|bmp)$/i;

export function normalizeBookTitle(s: string): string {
  return s
    .replace(/[（(][^）)]*[）)]/g, '')
    .replace(/[《》\s·•\-_:：.,，。!！?？]/g, '')
    .toLowerCase();
}

export function normalizeMatchText(s: string): string {
  return s.replace(/[\s\p{P}]/gu, '').toLowerCase();
}

export function isTitleMatch(a: string, b: string): boolean {
  const na = normalizeBookTitle(a);
  const nb = normalizeBookTitle(b);
  return Boolean(na && nb && (na === nb || na.includes(nb) || nb.includes(na)));
}

/**
 * Pure-JS zero-dependency image dimension reader (PNG / JPEG / GIF / WebP)
 * so EPUB image URLs can embed #w=..&h=.. for zero-CLS aspect-ratio placeholders.
 */
export function readImageDimensions(buf: Buffer): { width: number; height: number } | null {
  if (buf.length < 24) return null;
  // PNG: 89 50 4E 47 0D 0A 1A 0A, IHDR width@16, height@20
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    const width = buf.readUInt32BE(16);
    const height = buf.readUInt32BE(20);
    return width > 0 && height > 0 ? { width, height } : null;
  }
  // GIF: "GIF8"
  if (buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x38) {
    const width = buf.readUInt16LE(6);
    const height = buf.readUInt16LE(8);
    return width > 0 && height > 0 ? { width, height } : null;
  }
  // JPEG: FF D8
  if (buf[0] === 0xff && buf[1] === 0xd8) {
    let offset = 2;
    while (offset + 9 < buf.length) {
      if (buf[offset] !== 0xff) break;
      const marker = buf[offset + 1];
      offset += 2;
      if (marker === 0xd8 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7)) continue;
      if (offset + 2 > buf.length) break;
      const len = buf.readUInt16BE(offset);
      if (len < 2 || offset + len > buf.length) break;
      // SOF0..SOF3, SOF5..SOF7, SOF9..SOF11, SOF13..SOF15
      if (
        (marker >= 0xc0 && marker <= 0xc3) ||
        (marker >= 0xc5 && marker <= 0xc7) ||
        (marker >= 0xc9 && marker <= 0xcb) ||
        (marker >= 0xcd && marker <= 0xcf)
      ) {
        const height = buf.readUInt16BE(offset + 3);
        const width = buf.readUInt16BE(offset + 5);
        return width > 0 && height > 0 ? { width, height } : null;
      }
      offset += len;
    }
  }
  // WebP: RIFF....WEBP
  if (
    buf.toString('ascii', 0, 4) === 'RIFF' &&
    buf.toString('ascii', 8, 12) === 'WEBP' &&
    buf.length >= 30
  ) {
    const chunk = buf.toString('ascii', 12, 16);
    if (chunk === 'VP8X') {
      const width = 1 + (buf[24] | (buf[25] << 8) | (buf[26] << 16));
      const height = 1 + (buf[27] | (buf[28] << 8) | (buf[29] << 16));
      return width > 0 && height > 0 ? { width, height } : null;
    }
    if (chunk === 'VP8 ' && buf.length >= 30) {
      const width = buf.readUInt16LE(26) & 0x3fff;
      const height = buf.readUInt16LE(28) & 0x3fff;
      return width > 0 && height > 0 ? { width, height } : null;
    }
  }
  return null;
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(Number(dec)))
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)));
}

function normalizeZipPath(baseDir: string, href: string): string {
  let cleanHref = href.split('#')[0].split('?')[0];
  try {
    cleanHref = decodeURIComponent(cleanHref);
  } catch {
    // keep raw if malformed percent encoding
  }
  const joined = baseDir ? `${baseDir}/${cleanHref}` : cleanHref;
  return path.posix.normalize(joined).replace(/^\/+/, '');
}

function htmlToText(
  rawHtml: string,
  options?: { htmlZipPath?: string; imageUrlMap?: Map<string, string> }
): string {
  let s = rawHtml;
  s = s.replace(/<(script|style|head)[\s\S]*?<\/\1>/gi, '');

  // Preserve EPUB images in-place as markdown image paragraphs
  if (options?.htmlZipPath && options?.imageUrlMap && options.imageUrlMap.size > 0) {
    const htmlDir = path.posix.dirname(options.htmlZipPath);
    const cleanDir = htmlDir === '.' ? '' : htmlDir;
    const resolveImg = (src: string) => {
      const normalized = normalizeZipPath(cleanDir, src);
      return options.imageUrlMap!.get(normalized) || options.imageUrlMap!.get(normalized.toLowerCase()) || '';
    };

    s = s.replace(/<img\b[^>]*\bsrc\s*=\s*["']([^"']+)["'][^>]*>/gi, (full, src) => {
      const url = resolveImg(src);
      if (!url) return '';
      const altMatch = full.match(/\balt\s*=\s*["']([^"']*)["']/i);
      const alt = altMatch?.[1] ? decodeHtmlEntities(altMatch[1]).replace(/[\[\]\n]/g, ' ').trim() : '插图';
      return `\n\n![${alt || '插图'}](${url})\n\n`;
    });

    // Also handle SVG <image xlink:href="..."> often used for cover / full-page figures
    s = s.replace(/<image\b[^>]*(?:xlink:)?href\s*=\s*["']([^"']+)["'][^>]*\/?>/gi, (_full, src) => {
      const url = resolveImg(src);
      return url ? `\n\n![插图](${url})\n\n` : '';
    });
  }

  s = s.replace(/<\/(p|div|h[1-6]|li|tr|blockquote|section|article|figcaption)\s*>/gi, '\n\n');
  s = s.replace(/<br\s*\/?>/gi, '\n');
  s = s.replace(/<[^>]+>/g, '');
  s = decodeHtmlEntities(s);
  s = s.replace(/\r\n/g, '\n');
  s = s.replace(/[ \t]+\n/g, '\n');
  s = s.replace(/\n{3,}/g, '\n\n');
  return s.trim();
}

function parseEpub(buffer: Buffer, fallbackTitle: string, bookId?: string): ParsedBook {
  const zip = new AdmZip(buffer);
  const entries = zip.getEntries();
  const entryMap = new Map<string, AdmZip.IZipEntry>();
  for (const e of entries) {
    entryMap.set(e.entryName, e);
  }

  // Extract all images to <DATA_DIR>/book_assets/<bookId>/ if bookId is provided
  const imageUrlMap = new Map<string, string>();
  if (bookId) {
    const dataRoot = process.env.DATA_DIR
      ? path.resolve(process.env.DATA_DIR)
      : path.resolve(process.cwd(), 'data');
    const assetsRoot = path.join(dataRoot, 'book_assets', bookId);
    fs.mkdirSync(assetsRoot, { recursive: true });
    let imgCounter = 0;
    for (const e of entries) {
      if (e.isDirectory || !IMAGE_EXT_RE.test(e.entryName)) continue;
      const ext = path.extname(e.entryName).toLowerCase() || '.png';
      const fileName = `img_${String(++imgCounter).padStart(4, '0')}${ext}`;
      try {
        const imgBuf = e.getData();
        fs.writeFileSync(path.join(assetsRoot, fileName), imgBuf);
        const dims = readImageDimensions(imgBuf);
        const dimHash = dims ? `#w=${dims.width}&h=${dims.height}` : '';
        const url = `/api/books/${bookId}/assets/${fileName}${dimHash}`;
        imageUrlMap.set(e.entryName, url);
        imageUrlMap.set(e.entryName.toLowerCase(), url);
      } catch {
        // skip unreadable asset
      }
    }
  }

  let title = fallbackTitle;
  let author = '';
  let coverUrl = '';
  let spineFiles: string[] = [];

  // 1. Parse OPF for metadata, cover image, and spine order
  const opfEntry = entries.find((e) => e.entryName.toLowerCase().endsWith('.opf'));
  if (opfEntry) {
    const opfXml = opfEntry.getData().toString('utf8');
    const opfDir = path.posix.dirname(opfEntry.entryName);
    const cleanDir = opfDir === '.' ? '' : opfDir;

    const titleMatch = opfXml.match(/<dc:title[^>]*>([\s\S]*?)<\/dc:title>/i);
    if (titleMatch?.[1]?.trim()) title = decodeHtmlEntities(titleMatch[1].trim());
    const authorMatch = opfXml.match(/<dc:creator[^>]*>([\s\S]*?)<\/dc:creator>/i);
    if (authorMatch?.[1]?.trim()) author = decodeHtmlEntities(authorMatch[1].trim());

    const manifest = new Map<string, string>();
    let coverItemId =
      opfXml.match(/<meta[^>]*name=["']cover["'][^>]*content=["']([^"']+)["']/i)?.[1] ||
      opfXml.match(/<meta[^>]*content=["']([^"']+)["'][^>]*name=["']cover["']/i)?.[1] ||
      '';
    let coverPropHref = '';

    const itemRegex = /<item\s+([^>]+?)\/?>/gi;
    let m: RegExpExecArray | null;
    while ((m = itemRegex.exec(opfXml)) !== null) {
      const attrs = m[1];
      const id = attrs.match(/\bid\s*=\s*["']([^"']+)["']/i)?.[1];
      const href = attrs.match(/\bhref\s*=\s*["']([^"']+)["']/i)?.[1];
      const props = attrs.match(/\bproperties\s*=\s*["']([^"']+)["']/i)?.[1] || '';
      if (id && href) {
        const norm = normalizeZipPath(cleanDir, href);
        manifest.set(id, norm);
        if (props.includes('cover-image')) {
          coverPropHref = norm;
        }
      }
    }

    const coverZipPath = coverPropHref || (coverItemId ? manifest.get(coverItemId) || '' : '');
    if (coverZipPath) {
      coverUrl = imageUrlMap.get(coverZipPath) || imageUrlMap.get(coverZipPath.toLowerCase()) || '';
    }

    const itemrefRegex = /<itemref\s+[^>]*idref\s*=\s*["']([^"']+)["'][^>]*\/?>/gi;
    while ((m = itemrefRegex.exec(opfXml)) !== null) {
      const file = manifest.get(m[1]);
      if (file && entryMap.has(file)) {
        spineFiles.push(file);
      }
    }
  }

  // Fallback cover detection: filename containing "cover"
  if (!coverUrl && imageUrlMap.size > 0) {
    for (const [zipName, url] of imageUrlMap.entries()) {
      if (/cover/i.test(path.posix.basename(zipName))) {
        coverUrl = url;
        break;
      }
    }
  }

  if (spineFiles.length === 0) {
    spineFiles = entries
      .map((e) => e.entryName)
      .filter((n) => /\.x?html?$/i.test(n))
      .sort();
  }

  const order = new Map<string, number>();
  spineFiles.forEach((f, idx) => order.set(f, idx));

  // 2. Try toc.ncx for chapter boundaries; fallback to EPUB3 nav.xhtml
  const tocPoints: { title: string; file: string }[] = [];
  const ncxEntry = entries.find((e) => e.entryName.toLowerCase().endsWith('.ncx'));
  if (ncxEntry) {
    const ncxXml = ncxEntry.getData().toString('utf8');
    const ncxDir = path.posix.dirname(ncxEntry.entryName);
    const cleanDir = ncxDir === '.' ? '' : ncxDir;
    const navRegex =
      /<navPoint\b[^>]*>[\s\S]*?<text>([\s\S]*?)<\/text>[\s\S]*?<content[^>]*src=["']([^"']+)["']/gi;
    let m: RegExpExecArray | null;
    const seenFiles = new Set<string>();
    while ((m = navRegex.exec(ncxXml)) !== null) {
      const label = decodeHtmlEntities(m[1].replace(/<[^>]+>/g, '').trim());
      const file = normalizeZipPath(cleanDir, m[2]);
      if (label && order.has(file) && !seenFiles.has(file)) {
        seenFiles.add(file);
        tocPoints.push({ title: label, file });
      }
    }
  } else {
    const navEntry = entries.find((e) => /nav\.x?html?$/i.test(e.entryName));
    if (navEntry) {
      const navHtml = navEntry.getData().toString('utf8');
      const navDir = path.posix.dirname(navEntry.entryName);
      const cleanDir = navDir === '.' ? '' : navDir;
      const tocMatch = navHtml.match(/<nav[^>]*epub:type=["'][^"']*toc[^"']*["'][^>]*>([\s\S]*?)<\/nav>/i);
      const scope = tocMatch ? tocMatch[1] : navHtml;
      const aRegex = /<a[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
      let m: RegExpExecArray | null;
      const seenFiles = new Set<string>();
      while ((m = aRegex.exec(scope)) !== null) {
        const file = normalizeZipPath(cleanDir, m[1]);
        const label = decodeHtmlEntities(m[2].replace(/<[^>]+>/g, '').trim());
        if (label && order.has(file) && !seenFiles.has(file)) {
          seenFiles.add(file);
          tocPoints.push({ title: label, file });
        }
      }
    }
  }

  const chapters: ParsedChapter[] = [];
  if (tocPoints.length >= 2) {
    tocPoints.sort((a, b) => (order.get(a.file) ?? 0) - (order.get(b.file) ?? 0));
    for (let i = 0; i < tocPoints.length; i++) {
      const start = order.get(tocPoints[i].file) ?? 0;
      const end =
        i + 1 < tocPoints.length ? (order.get(tocPoints[i + 1].file) ?? spineFiles.length) : spineFiles.length;
      const bodyParts: string[] = [];
      for (let j = start; j < Math.max(end, start + 1); j++) {
        const entry = entryMap.get(spineFiles[j]);
        if (entry) {
          const text = htmlToText(entry.getData().toString('utf8'), {
            htmlZipPath: spineFiles[j],
            imageUrlMap,
          });
          if (text.length > 0) bodyParts.push(text);
        }
      }
      const content = bodyParts.join('\n\n').trim();
      if (content.length >= 10) {
        chapters.push({ title: tocPoints[i].title, content });
      }
    }
  }

  // Fallback: each spine html file is a chapter
  if (chapters.length === 0) {
    spineFiles.forEach((file, idx) => {
      const entry = entryMap.get(file);
      if (!entry) return;
      const raw = entry.getData().toString('utf8');
      const hMatch = raw.match(/<h[1-3][^>]*>([\s\S]*?)<\/h[1-3]>/i);
      const chapTitle = hMatch
        ? decodeHtmlEntities(hMatch[1].replace(/<[^>]+>/g, '').trim())
        : `第 ${idx + 1} 节`;
      const content = htmlToText(raw, { htmlZipPath: file, imageUrlMap });
      if (content.length >= 20) {
        chapters.push({ title: chapTitle || `第 ${idx + 1} 节`, content });
      }
    });
  }

  if (chapters.length === 0) {
    throw new Error('未能从 EPUB 中提取到正文内容（可能是纯图片扫描版）');
  }

  return { title, author, sourceFormat: 'epub', coverUrl, chapters };
}

async function parsePdf(buffer: Buffer, fallbackTitle: string): Promise<ParsedBook> {
  const pdf = await getDocumentProxy(new Uint8Array(buffer));
  const { text } = await extractText(pdf, { mergePages: false });
  const pages = Array.isArray(text) ? text : [String(text || '')];

  const nonEmptyPages = pages
    .map((p, idx) => ({ page: idx + 1, text: p.replace(/\s+\n/g, '\n').trim() }))
    .filter((p) => p.text.length > 10);

  if (nonEmptyPages.length === 0) {
    throw new Error('未能从 PDF 中提取到文字（如果是扫描版 PDF，请先做 OCR 再上传）');
  }

  const PAGE_GROUP = 8;
  const chapters: ParsedChapter[] = [];
  for (let i = 0; i < nonEmptyPages.length; i += PAGE_GROUP) {
    const slice = nonEmptyPages.slice(i, i + PAGE_GROUP);
    const startP = slice[0].page;
    const endP = slice[slice.length - 1].page;
    const firstLine = slice[0].text.split('\n').find((l) => l.trim().length >= 2)?.trim() || '';
    const snippet = firstLine.length > 26 ? `${firstLine.slice(0, 26)}…` : firstLine;
    const title = `P${startP}–P${endP}${snippet ? ` · ${snippet}` : ''}`;
    chapters.push({
      title,
      content: slice.map((s) => `【第 ${s.page} 页】\n${s.text}`).join('\n\n'),
    });
  }

  return { title: fallbackTitle, author: '', sourceFormat: 'pdf', coverUrl: '', chapters };
}

export function parsePlainText(raw: string, fallbackTitle: string, format: 'txt' | 'md'): ParsedBook {
  const text = raw.replace(/\r\n/g, '\n').trim();
  if (!text) throw new Error('文件内容为空');

  const lines = text.split('\n');
  const headingPattern =
    format === 'md'
      ? /^#{1,2}\s+(.+)$/
      : /^(?:第[一二三四五六七八九十百千万0-9]+[章节回篇部分]\s*.*|Chapter\s+\d+.*)$/i;

  const chapters: ParsedChapter[] = [];
  let currentTitle = '前言 / 开篇';
  let bufferLines: string[] = [];

  for (const line of lines) {
    const m = line.trim().match(headingPattern);
    if (m) {
      const body = bufferLines.join('\n').trim();
      if (body.length > 0) {
        chapters.push({ title: currentTitle, content: body });
      }
      currentTitle = (m[1] || m[0]).trim();
      bufferLines = [];
    } else {
      bufferLines.push(line);
    }
  }
  const tail = bufferLines.join('\n').trim();
  if (tail.length > 0) {
    chapters.push({ title: currentTitle, content: tail });
  }

  if (chapters.length <= 1 && text.length > 8000) {
    const chunks: ParsedChapter[] = [];
    const CHUNK_SIZE = 6000;
    for (let i = 0; i < text.length; i += CHUNK_SIZE) {
      chunks.push({
        title: `第 ${chunks.length + 1} 部分`,
        content: text.slice(i, i + CHUNK_SIZE).trim(),
      });
    }
    return { title: fallbackTitle, author: '', sourceFormat: format, coverUrl: '', chapters: chunks };
  }

  return { title: fallbackTitle, author: '', sourceFormat: format, coverUrl: '', chapters };
}

export async function parseUploadedBook(
  buffer: Buffer,
  originalName: string,
  bookId?: string
): Promise<ParsedBook> {
  const ext = path.extname(originalName).toLowerCase();
  const baseName = path.basename(originalName, ext).trim() || '未命名书籍';

  if (ext === '.zip') {
    const zip = new AdmZip(buffer);
    const candidates = zip
      .getEntries()
      .filter((e) => !e.isDirectory && !/免责声明|readme/i.test(e.entryName));
    const pickByExt = (exts: string[]) =>
      candidates.find((e) => exts.includes(path.extname(e.entryName).toLowerCase()));
    const chosen =
      pickByExt(['.epub']) ||
      pickByExt(['.pdf']) ||
      pickByExt(['.md', '.markdown']) ||
      pickByExt(['.txt']);
    if (!chosen) {
      throw new Error('压缩包内未找到支持的电子书文件（.epub / .pdf / .txt / .md）');
    }
    const innerExt = path.extname(chosen.entryName).toLowerCase();
    const cleanOuterTitle = baseName.replace(/^\d+[-_\s]+/, '').trim() || baseName;
    return parseUploadedBook(chosen.getData(), `${cleanOuterTitle}${innerExt}`, bookId);
  }

  if (ext === '.epub') {
    return parseEpub(buffer, baseName, bookId);
  }
  if (ext === '.pdf') {
    return parsePdf(buffer, baseName);
  }
  if (ext === '.md' || ext === '.markdown') {
    return parsePlainText(buffer.toString('utf8'), baseName, 'md');
  }
  if (ext === '.txt') {
    return parsePlainText(buffer.toString('utf8'), baseName, 'txt');
  }
  throw new Error(`暂不支持 ${ext || '该'} 格式，请上传 .epub / .pdf / .zip / .txt / .md 文件`);
}
