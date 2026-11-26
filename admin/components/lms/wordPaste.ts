/** Turn a Word clipboard HTML fragment into editor HTML. */

const KEEP_STYLE = ["font-size", "color", "background-color", "text-align"] as const;

export function isWordHtml(html: string): boolean {
  return /class\s*=\s*["']?Mso|urn:schemas-microsoft-com|<o:p\b|mso-list:|MsoNormal|MsoList/i.test(html);
}

export function cleanWordHtml(html: string): { html: string; skippedFileImages: number } {
  const stripped = html
    .replace(/<!--\[if[\s\S]*?<!\[endif\]-->/gi, "")
    .replace(/<!\[if[\s\S]*?<!\[endif\]>/gi, "");
  const doc = new DOMParser().parseFromString(stripped, "text/html");
  doc.querySelectorAll("style, script, meta, link, title, xml").forEach((node) => node.remove());
  removeComments(doc);
  stripOfficeTags(doc.body);
  convertLists(doc.body);
  promoteHeadings(doc.body);
  let skippedFileImages = 0;
  doc.querySelectorAll("img").forEach((img) => {
    const src = img.getAttribute("src") || "";
    if (!src || /^file:/i.test(src) || /^cid:/i.test(src)) {
      skippedFileImages += 1;
      img.remove();
    }
  });
  promoteDocsFormatting(doc.body);
  doc.body.querySelectorAll("*").forEach((el) => cleanElement(el as HTMLElement));
  ensureTableCells(doc.body);
  dropEmptyColumns(doc.body);
  liftBlockImages(doc.body);
  return { html: doc.body.innerHTML, skippedFileImages };
}

export function dataUrlToFile(dataUrl: string, name: string): File | null {
  const match = dataUrl.match(/^data:(image\/[a-zA-Z0-9.+-]+)(?:;[^,]*)?;base64,([\s\S]+)$/i);
  if (!match) return null;
  const type = match[1].toLowerCase();
  const payload = match[2].replace(/\s/g, "");
  if (!payload || !/^[A-Za-z0-9+/=]+$/.test(payload)) return null;
  try {
    const binary = atob(payload);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
    const extension = type.split("/")[1]?.replace("jpeg", "jpg").replace(/[^a-z0-9].*$/i, "") || "png";
    return new File([bytes], name.endsWith(`.${extension}`) ? name : `${name}.${extension}`, { type });
  } catch {
    return null;
  }
}

export async function replaceDataImages(
  html: string,
  upload: (file: File) => Promise<string>,
): Promise<string> {
  const doc = new DOMParser().parseFromString(html, "text/html");
  const images = Array.from(doc.querySelectorAll("img"));
  let index = 0;
  for (const img of images) {
    const src = img.getAttribute("src") || "";
    if (!src.startsWith("data:image/")) continue;
    index += 1;
    const file = dataUrlToFile(src, `word-image-${index}`);
    if (!file) continue;
    const url = await upload(file);
    img.setAttribute("src", url);
  }
  return doc.body.innerHTML;
}

export function isDocsHtml(html: string): boolean {
  return /docs-internal-guid|googleusercontent\.com|docs\.google\.com/i.test(html);
}

export function isGoogleImageUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:") return false;
    const host = parsed.hostname.toLowerCase().replace(/\.$/, "");
    return host === "docs.google.com" || host === "googleusercontent.com" || host.endsWith(".googleusercontent.com");
  } catch {
    return false;
  }
}

export function cleanDocsHtml(html: string): { html: string; skippedFileImages: number } {
  const doc = new DOMParser().parseFromString(html, "text/html");
  doc.querySelectorAll("style, script, meta, link, title").forEach((node) => node.remove());
  removeComments(doc);
  stripOfficeTags(doc.body);
  doc.querySelectorAll("[id^='docs-internal-guid']").forEach((node) => unwrap(node));
  promoteDocsFormatting(doc.body);
  doc.body.querySelectorAll("*").forEach((el) => cleanElement(el as HTMLElement));
  ensureTableCells(doc.body);
  dropEmptyColumns(doc.body);
  liftBlockImages(doc.body);
  return { html: doc.body.innerHTML, skippedFileImages: 0 };
}

export async function replaceRemoteImages(
  html: string,
  upload: (file: File) => Promise<string>,
  fetchRemote: (url: string) => Promise<string>,
  spareFiles: File[] = [],
): Promise<{ html: string; skipped: number }> {
  const doc = new DOMParser().parseFromString(html, "text/html");
  const spares = spareFiles.slice();
  let skipped = 0;
  let index = 0;
  for (const img of Array.from(doc.querySelectorAll("img"))) {
    const src = img.getAttribute("src") || "";
    if (src.startsWith("/api/uploads/") || src.startsWith("/uploads/")) continue;
    if (src.startsWith("data:image/")) {
      index += 1;
      try {
        const file = dataUrlToFile(src, `docs-image-${index}`);
        if (file) {
          img.setAttribute("src", await upload(file));
          continue;
        }
        if (await useSpareImage(img, spares, upload)) continue;
      } catch {
        if (await useSpareImage(img, spares, upload)) continue;
      }
      skipped += 1;
      img.remove();
      continue;
    }
    if (src.startsWith("data:")) continue;
    if (!src.startsWith("https://")) {
      if (!(await useSpareImage(img, spares, upload))) {
        skipped += 1;
        img.remove();
      }
      continue;
    }
    index += 1;
    try {
      const file = await readRemoteImage(src, index);
      if (file) {
        img.setAttribute("src", await upload(file));
        continue;
      }
      if (isGoogleImageUrl(src)) {
        img.setAttribute("src", await fetchRemote(src));
        continue;
      }
      if (!(await useSpareImage(img, spares, upload))) throw new Error("unreadable");
    } catch {
      if (await useSpareImage(img, spares, upload)) continue;
      skipped += 1;
      img.remove();
    }
  }
  return { html: doc.body.innerHTML, skipped };
}

async function useSpareImage(
  img: HTMLImageElement,
  spareFiles: File[],
  upload: (file: File) => Promise<string>,
): Promise<boolean> {
  const file = spareFiles.shift();
  if (!file) return false;
  img.setAttribute("src", await upload(file));
  return true;
}

async function readRemoteImage(src: string, index: number): Promise<File | null> {
  try {
    const response = await fetch(src, { referrerPolicy: "no-referrer" });
    if (!response.ok) return null;
    const blob = await response.blob();
    const type = blob.type.startsWith("image/") ? blob.type.split(";")[0] : await sniffImageType(blob);
    if (!type) return null;
    const extension = type.split("/")[1]?.replace("jpeg", "jpg") || "png";
    if (!/^[a-z0-9]+$/.test(extension)) return null;
    return new File([blob], `docs-image-${index}.${extension}`, { type });
  } catch {
    return null;
  }
}

async function sniffImageType(blob: Blob): Promise<string | null> {
  const bytes = new Uint8Array(await blob.slice(0, 12).arrayBuffer());
  if (bytes.length >= 4 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    return "image/png";
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (bytes.length >= 3 && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46) return "image/gif";
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return "image/webp";
  }
  return null;
}

function promoteDocsFormatting(root: HTMLElement) {
  root.querySelectorAll("span").forEach((span) => {
    const style = span.getAttribute("style") || "";
    const bold = /font-weight:\s*(700|800|900|bold)/i.test(style);
    const italic = /font-style:\s*italic/i.test(style);
    const underline = /text-decoration:[^;]*underline/i.test(style);
    if (!bold && !italic && !underline) return;
    span.querySelectorAll("img").forEach((img) => span.parentElement?.insertBefore(img, span));
    if (!span.childNodes.length) {
      span.remove();
      return;
    }
    if (bold) wrapChildren(span, "strong");
    if (italic) wrapChildren(span, "em");
    if (underline) wrapChildren(span, "u");
  });
}

function wrapChildren(el: Element, tag: string) {
  const wrapper = el.ownerDocument.createElement(tag);
  while (el.firstChild) wrapper.appendChild(el.firstChild);
  el.appendChild(wrapper);
}

const BLOCK_IMAGE_PARENTS = new Set(["BODY", "LI", "TD", "TH", "BLOCKQUOTE", "DIV"]);

function liftBlockImages(root: HTMLElement) {
  for (const img of Array.from(root.querySelectorAll("img"))) {
    if (!img.style.textAlign) {
      let ancestor = img.parentElement;
      while (ancestor && ancestor !== root) {
        const align = ancestor.style.textAlign;
        if (align === "left" || align === "center" || align === "right" || align === "justify") {
          img.style.textAlign = align;
          break;
        }
        ancestor = ancestor.parentElement;
      }
    }
    let node: Element = img;
    while (node.parentElement && !BLOCK_IMAGE_PARENTS.has(node.parentElement.tagName)) {
      const parent = node.parentElement;
      if (!parent.parentElement) break;
      const meaningful = Array.from(parent.childNodes).filter((child) => {
        if (child.nodeType === Node.TEXT_NODE) return (child.textContent || "").replace(/\u00a0/g, " ").trim() !== "";
        return child.nodeType === Node.ELEMENT_NODE;
      });
      if (meaningful.length <= 1) {
        parent.replaceWith(node);
        continue;
      }
      if (meaningful[meaningful.length - 1] === node) parent.after(node);
      else parent.before(node);
    }
  }
}

function removeComments(root: Document | HTMLElement) {
  const doc = root.nodeType === Node.DOCUMENT_NODE ? (root as Document) : root.ownerDocument;
  if (!doc) return;
  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_COMMENT);
  const comments: Comment[] = [];
  while (walker.nextNode()) comments.push(walker.currentNode as Comment);
  comments.forEach((comment) => comment.remove());
}

function stripOfficeTags(root: HTMLElement) {
  let pending = true;
  while (pending) {
    pending = false;
    for (const el of Array.from(root.querySelectorAll("*"))) {
      if (!el.tagName.includes(":")) continue;
      unwrap(el);
      pending = true;
      break;
    }
  }
}

function unwrap(el: Element) {
  const parent = el.parentNode;
  if (!parent) return;
  while (el.firstChild) parent.insertBefore(el.firstChild, el);
  el.remove();
}

function peekList(el: Element): { level: number; ordered: boolean } | null {
  if (el.tagName !== "P" && el.tagName !== "H1" && el.tagName !== "H2" && el.tagName !== "H3") return null;
  const style = el.getAttribute("style") || "";
  const className = el.getAttribute("class") || "";
  const levelMatch = style.match(/mso-list:\s*l\d+\s+level(\d+)/i);
  if (!levelMatch && !/MsoList/i.test(className)) return null;
  const marker = markerText(el);
  return {
    level: levelMatch ? Math.max(1, Number(levelMatch[1])) : 1,
    ordered: /^(\d+|[a-z]|[ivxlcdm]+)[.)]$/i.test(marker),
  };
}

function markerText(el: Element): string {
  const ignore = findIgnore(el);
  const fromIgnore = (ignore?.textContent || "").replace(/\u00a0/g, " ").trim();
  if (fromIgnore) return fromIgnore.split(/\s+/)[0] || "";
  const text = (el.textContent || "").replace(/\u00a0/g, " ").trim();
  const match = text.match(/^(\d+[.)]|[a-z][.)]|[ivxlcdm]+[.)]|[•·●○■▪‣])\s*/i);
  return match?.[1] || "";
}

function findIgnore(el: Element): HTMLElement | null {
  return (
    Array.from(el.querySelectorAll("span")).find((span) =>
      /mso-list\s*:\s*Ignore/i.test(span.getAttribute("style") || ""),
    ) ?? null
  );
}

function isBlankText(node: ChildNode): boolean {
  return node.nodeType === Node.TEXT_NODE && !(node.textContent || "").replace(/\u00a0/g, " ").trim();
}

function convertLists(parent: HTMLElement) {
  const nodes = Array.from(parent.childNodes);
  const fragment = document.createDocumentFragment();
  let index = 0;
  while (index < nodes.length) {
    const node = nodes[index];
    if (isBlankText(node)) {
      fragment.appendChild(node);
      index += 1;
      continue;
    }
    if (node.nodeType === Node.ELEMENT_NODE && peekList(node as Element)) {
      const built = buildList(nodes, index, peekList(node as Element)!.level);
      fragment.appendChild(built.list);
      index = built.next;
      continue;
    }
    fragment.appendChild(node);
    if (node.nodeType === Node.ELEMENT_NODE) convertLists(node as HTMLElement);
    index += 1;
  }
  parent.replaceChildren(...Array.from(fragment.childNodes));
}

function buildList(
  nodes: ChildNode[],
  start: number,
  level: number,
): { list: HTMLElement; next: number } {
  const first = peekList(nodes[start] as Element)!;
  const list = document.createElement(first.ordered ? "ol" : "ul");
  let index = start;
  while (index < nodes.length) {
    const node = nodes[index];
    if (isBlankText(node)) {
      index += 1;
      continue;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) break;
    const meta = peekList(node as Element);
    if (!meta || meta.level < level) break;
    if (meta.level === level && meta.ordered !== first.ordered) break;
    if (meta.level > level) {
      const nested = buildList(nodes, index, meta.level);
      const last = list.lastElementChild;
      if (last) last.appendChild(nested.list);
      else {
        const item = document.createElement("li");
        item.appendChild(document.createElement("p"));
        item.appendChild(nested.list);
        list.appendChild(item);
      }
      index = nested.next;
      continue;
    }
    list.appendChild(takeListItem(node as HTMLElement));
    index += 1;
  }
  return { list, next: index };
}

function takeListItem(el: HTMLElement): HTMLElement {
  const ignore = findIgnore(el);
  ignore?.remove();
  if (!ignore) stripLeadingMarker(el);
  const paragraph = document.createElement("p");
  const align = textAlign(el.getAttribute("style") || "");
  if (align) paragraph.setAttribute("style", `text-align: ${align}`);
  while (el.firstChild) paragraph.appendChild(el.firstChild);
  const item = document.createElement("li");
  item.appendChild(paragraph);
  return item;
}

function stripLeadingMarker(el: HTMLElement) {
  const walker = el.ownerDocument.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  const textNode = walker.nextNode() as Text | null;
  if (!textNode) return;
  textNode.data = textNode.data.replace(/^(?:\u00a0|\s)*(?:\d+[.)]|[a-z][.)]|[ivxlcdm]+[.)]|[•·●○■▪‣])\s*/i, "");
}

function promoteHeadings(root: HTMLElement) {
  root.querySelectorAll("p").forEach((paragraph) => {
    const level = headingLevel(paragraph);
    if (!level) return;
    const heading = document.createElement(`h${level}`);
    while (paragraph.firstChild) heading.appendChild(paragraph.firstChild);
    const style = filterStyle(paragraph.getAttribute("style") || "");
    if (style) heading.setAttribute("style", style);
    paragraph.replaceWith(heading);
  });
}

function headingLevel(el: Element): number | null {
  const className = el.getAttribute("class") || "";
  if (/MsoTitle/i.test(className)) return 1;
  const named = className.match(/MsoHeading(\d)/i);
  if (named) return Math.min(3, Number(named[1]) || 1);
  const outline = (el.getAttribute("style") || "").match(/mso-outline-level:\s*(\d)/i);
  if (outline) return Math.min(3, Number(outline[1]) || 1);
  return null;
}

function cellWidthPx(el: HTMLElement): number | null {
  const style = el.getAttribute("style") || "";
  const fromStyle = style.match(/(?:^|;)\s*width:\s*([\d.]+)\s*(px|pt)\b/i);
  if (fromStyle) {
    const amount = Number(fromStyle[1]);
    if (!Number.isFinite(amount) || amount <= 0) return null;
    return fromStyle[2].toLowerCase() === "pt" ? Math.round((amount * 96) / 72) : Math.round(amount);
  }
  const plain = (el.getAttribute("width") || "").match(/^([\d.]+)$/);
  if (!plain) return null;
  const amount = Number(plain[1]);
  if (!Number.isFinite(amount) || amount <= 0) return null;
  return Math.round(amount);
}

function cellIsEmpty(cell: HTMLTableCellElement): boolean {
  if (cell.querySelector("img, table")) return false;
  return !(cell.textContent || "").replace(/\u00a0/g, " ").trim();
}

function dropEmptyColumns(root: HTMLElement) {
  root.querySelectorAll("table").forEach((node) => {
    const table = node as HTMLTableElement;
    const rows = Array.from(table.rows);
    const grid: HTMLTableCellElement[][] = rows.map(() => []);
    rows.forEach((row, rowIndex) => {
      let column = 0;
      Array.from(row.cells).forEach((cell) => {
        while (grid[rowIndex][column]) column += 1;
        const colSpan = Math.max(1, cell.colSpan || 1);
        const rowSpan = Math.max(1, cell.rowSpan || 1);
        for (let rr = rowIndex; rr < Math.min(rows.length, rowIndex + rowSpan); rr += 1) {
          for (let cc = column; cc < column + colSpan; cc += 1) grid[rr][cc] = cell;
        }
        column += colSpan;
      });
    });
    const width = grid.reduce((max, row) => Math.max(max, row.length), 0);
    const drop = new Set<number>();
    for (let column = 0; column < width; column += 1) {
      const seen = new Set<HTMLTableCellElement>();
      let empty = true;
      for (const row of grid) {
        const cell = row[column];
        if (!cell || seen.has(cell)) continue;
        seen.add(cell);
        if (!cellIsEmpty(cell)) {
          empty = false;
          break;
        }
      }
      if (empty) drop.add(column);
    }
    if (drop.size === 0) return;
    const removed = new Set<HTMLTableCellElement>();
    grid.forEach((row) => {
      row.forEach((cell, column) => {
        if (!cell || removed.has(cell)) return;
        let start = column;
        while (start > 0 && row[start - 1] === cell) start -= 1;
        if (start !== column) return;
        const span = Math.max(1, cell.colSpan || 1);
        let covered = 0;
        for (let index = 0; index < span; index += 1) if (drop.has(start + index)) covered += 1;
        if (covered === span) {
          removed.add(cell);
          cell.remove();
        }
      });
    });
    rows.forEach((row) => {
      if (row.cells.length === 0) row.remove();
    });
  });
}

function ensureTableCells(root: HTMLElement) {
  root.querySelectorAll("td, th").forEach((cell) => {
    const blocks = new Set(["P", "H1", "H2", "H3", "UL", "OL", "BLOCKQUOTE", "TABLE", "HR", "IMG"]);
    const children = Array.from(cell.childNodes);
    const hasBlock = children.some(
      (node) => node.nodeType === Node.ELEMENT_NODE && blocks.has((node as Element).tagName),
    );
    if (!hasBlock) {
      const paragraph = document.createElement("p");
      while (cell.firstChild) paragraph.appendChild(cell.firstChild);
      cell.appendChild(paragraph);
      return;
    }
    let pending: ChildNode[] = [];
    const flush = (before: ChildNode | null) => {
      if (!pending.length) return;
      const paragraph = document.createElement("p");
      pending.forEach((node) => paragraph.appendChild(node));
      cell.insertBefore(paragraph, before);
      pending = [];
    };
    children.forEach((node) => {
      const isBlock = node.nodeType === Node.ELEMENT_NODE && blocks.has((node as Element).tagName);
      if (isBlock) flush(node);
      else pending.push(node);
    });
    flush(null);
  });
}

function cleanElement(el: HTMLElement) {
  if (el.tagName === "FONT") {
    const color = el.getAttribute("color") || "";
    const span = document.createElement("span");
    if (isSafeColor(color)) span.setAttribute("style", `color: ${color}`);
    while (el.firstChild) span.appendChild(el.firstChild);
    el.replaceWith(span);
    cleanElement(span);
    return;
  }

  const colspan = el.getAttribute("colspan");
  const rowspan = el.getAttribute("rowspan");
  const href = el.getAttribute("href");
  const src = el.getAttribute("src");
  const alt = el.getAttribute("alt");
  const widthPx = el.tagName === "TD" || el.tagName === "TH" ? cellWidthPx(el) : null;
  const style = filterStyle(el.getAttribute("style") || "");
  for (const attribute of Array.from(el.attributes)) el.removeAttribute(attribute.name);

  if ((el.tagName === "TD" || el.tagName === "TH") && colspan && /^\d+$/.test(colspan)) {
    el.setAttribute("colspan", colspan);
  }
  if ((el.tagName === "TD" || el.tagName === "TH") && rowspan && /^\d+$/.test(rowspan)) {
    el.setAttribute("rowspan", rowspan);
  }
  if ((el.tagName === "TD" || el.tagName === "TH") && widthPx) {
    const spanCount = colspan && /^\d+$/.test(colspan) ? Math.max(1, Number(colspan)) : 1;
    const each = Math.max(1, Math.round(widthPx / spanCount));
    el.setAttribute("colwidth", Array.from({ length: spanCount }, () => String(each)).join(","));
  }
  if (el.tagName === "A" && href && /^(https?:|mailto:)/i.test(href.trim())) {
    el.setAttribute("href", href.trim());
  }
  if (el.tagName === "IMG" && src && !/^javascript:/i.test(src) && (src.startsWith("data:image/") || !src.startsWith("data:"))) {
    el.setAttribute("src", src);
    if (alt) el.setAttribute("alt", alt);
  }
  if (style) el.setAttribute("style", style);
  promoteHighlight(el);
  if (el.tagName === "SPAN" && !el.getAttribute("style") && el.attributes.length === 0) unwrap(el);
  if (el.tagName === "A" && !el.getAttribute("href")) unwrap(el);
}

function promoteHighlight(el: HTMLElement) {
  if (el.tagName !== "SPAN") return;
  const style = el.getAttribute("style") || "";
  const background = style.match(/(?:^|;)\s*background-color:\s*([^;]+)/i)?.[1]?.trim();
  if (!background) return;
  const rest = style
    .replace(/(?:^|;)\s*background-color:\s*[^;]+;?/i, ";")
    .replace(/^;+|;+$/g, "")
    .replace(/;{2,}/g, ";")
    .trim();
  const mark = document.createElement("mark");
  mark.setAttribute("style", `background-color: ${background}`);
  while (el.firstChild) mark.appendChild(el.firstChild);
  el.appendChild(mark);
  if (rest) el.setAttribute("style", rest);
  else el.removeAttribute("style");
  if (!el.getAttribute("style")) unwrap(el);
}

function filterStyle(style: string): string {
  const kept: string[] = [];
  for (const chunk of style.split(";")) {
    const colon = chunk.indexOf(":");
    if (colon <= 0) continue;
    const key = chunk.slice(0, colon).trim().toLowerCase();
    let value = chunk.slice(colon + 1).trim();
    if (key === "background" && isSafeColor(value)) {
      kept.push(`background-color: ${value}`);
      continue;
    }
    if (!KEEP_STYLE.includes(key as (typeof KEEP_STYLE)[number])) continue;
    if (/mso-|expression|url\s*\(/i.test(value)) continue;
    if (key === "font-size") {
      const normalized = normalizeFontSize(value);
      if (!normalized) continue;
      value = normalized;
    } else if ((key === "color" || key === "background-color") && !isSafeColor(value)) {
      continue;
    } else if (key === "text-align") {
      const align = textAlign(value);
      if (!align) continue;
      value = align;
    }
    kept.push(`${key}: ${value}`);
  }
  return kept.join("; ");
}

function textAlign(styleOrValue: string): string | null {
  const value = styleOrValue.includes(":")
    ? styleOrValue.match(/(?:^|;)\s*text-align:\s*([^;]+)/i)?.[1]?.trim().toLowerCase() || ""
    : styleOrValue.trim().toLowerCase();
  return value === "left" || value === "right" || value === "center" || value === "justify" ? value : null;
}

function normalizeFontSize(value: string): string | null {
  const point = value.match(/^([\d.]+)\s*pt$/i);
  if (point) return `${Math.max(1, Math.round((Number(point[1]) * 96) / 72))}px`;
  const pixel = value.match(/^([\d.]+)\s*px$/i);
  if (pixel) return `${Math.max(1, Math.round(Number(pixel[1])))}px`;
  return null;
}

function isSafeColor(value: string): boolean {
  const color = value.trim().toLowerCase();
  if (!color || /url\s*\(|expression|javascript/.test(color)) return false;
  if (/^#(?:[0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(color)) return true;
  if (/^rgba?\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}(?:\s*,\s*(?:0|1|0?\.\d+))?\s*\)$/i.test(color)) {
    return true;
  }
  return /^(?:black|white|red|green|blue|yellow|orange|gray|grey|purple|navy|teal|maroon|silver|fuchsia|aqua|lime|olive)$/.test(
    color,
  );
}
