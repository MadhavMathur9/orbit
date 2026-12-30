import * as Y from "yjs";
import type { PlanetRecord } from "../planet-store.ts";
import { sanitizeHtml } from "./html-sanitize.ts";

export interface ChatExportEntry {
  id: string;
  sender: string;
  text: string;
  ts: number;
  system?: boolean;
}

export interface OrbitSnapshotFile {
  format: "orbit-planet-snapshot-v1";
  exportedAt: number;
  planet: {
    title: string;
    description: string;
    category: PlanetRecord["category"];
  };
  docMarkdown: string;
  docHtml: string;
  boardElements: unknown[];
  chat?: ChatExportEntry[];
}

export function downloadBlob(filename: string, content: BlobPart, mime = "text/plain;charset=utf-8"): void {
  const blob = content instanceof Blob ? content : new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1500);
}

function serializeInlineMarkdown(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) {
    return node.textContent || "";
  }
  if (node.nodeType !== Node.ELEMENT_NODE) return "";
  const el = node as HTMLElement;
  const tag = el.tagName.toLowerCase();
  const inner = Array.from(el.childNodes).map(serializeInlineMarkdown).join("");

  if (tag === "strong" || tag === "b") return inner ? `**${inner}**` : "";
  if (tag === "em" || tag === "i") return inner ? `*${inner}*` : "";
  if (tag === "u") return inner ? `<u>${inner}</u>` : "";
  if (tag === "s" || tag === "del" || tag === "strike") return inner ? `~~${inner}~~` : "";
  if (tag === "code") return inner ? `\`${inner}\`` : "";
  if (tag === "mark") return inner ? `==${inner}==` : "";
  if (tag === "a") {
    const href = el.getAttribute("href") || "";
    return href ? `[${inner || href}](${href})` : inner;
  }
  if (tag === "img") {
    const src = el.getAttribute("src") || "";
    const alt = el.getAttribute("alt") || "image";
    return src ? `![${alt}](${src})` : "";
  }
  if (tag === "br") return "\n";
  return inner;
}

function serializeListMarkdown(listEl: HTMLElement, depth = 0): string {
  const tag = listEl.tagName.toLowerCase();
  const isTaskList = listEl.getAttribute("data-type") === "taskList";
  const indent = "  ".repeat(depth);
  const rows: string[] = [];
  let ordIndex = 1;

  for (const child of Array.from(listEl.children)) {
    if (child.tagName.toLowerCase() !== "li") continue;
    const li = child as HTMLElement;
    const checkedAttr = li.getAttribute("data-checked");
    const checkbox = li.querySelector('input[type="checkbox"]') as HTMLInputElement | null;
    const isChecked = checkedAttr === "true" || Boolean(checkbox?.checked);

    const inlineParts: string[] = [];
    const nestedLists: HTMLElement[] = [];

    for (const sub of Array.from(li.children)) {
      const sTag = sub.tagName.toLowerCase();
      if (sTag === "ul" || sTag === "ol") {
        nestedLists.push(sub as HTMLElement);
      } else if (sTag === "label") {
        continue;
      } else if (sTag === "div") {
        for (const innerChild of Array.from(sub.children)) {
          const iTag = innerChild.tagName.toLowerCase();
          if (iTag === "ul" || iTag === "ol") nestedLists.push(innerChild as HTMLElement);
          else inlineParts.push(serializeInlineMarkdown(innerChild).trim());
        }
      } else {
        inlineParts.push(serializeInlineMarkdown(sub).trim());
      }
    }

    if (inlineParts.length === 0) {
      inlineParts.push((li.textContent || "").trim());
    }

    const prefix = isTaskList
      ? `- [${isChecked ? "x" : " "}] `
      : tag === "ol"
        ? `${ordIndex++}. `
        : "- ";
    rows.push(`${indent}${prefix}${inlineParts.filter(Boolean).join(" ")}`);

    for (const nested of nestedLists) {
      rows.push(serializeListMarkdown(nested, depth + 1));
    }
  }

  return rows.filter(Boolean).join("\n");
}

function serializeTableMarkdown(tableEl: HTMLElement): string {
  const trs = Array.from(tableEl.querySelectorAll("tr"));
  if (trs.length === 0) return "";

  const matrix = trs.map((tr) =>
    Array.from(tr.children).map((cell) =>
      serializeInlineMarkdown(cell).replace(/\n+/g, " ").replace(/\|/g, "\\|").trim()
    )
  );
  const colCount = Math.max(...matrix.map((r) => r.length), 1);
  const normalizeRow = (row: string[]) =>
    `| ${Array.from({ length: colCount }, (_, i) => row[i] || "").join(" | ")} |`;

  const lines = [normalizeRow(matrix[0])];
  lines.push(`| ${Array.from({ length: colCount }, () => "---").join(" | ")} |`);
  for (let i = 1; i < matrix.length; i++) {
    lines.push(normalizeRow(matrix[i]));
  }
  return lines.join("\n");
}

export function htmlToSimpleMarkdown(html: string): string {
  const div = document.createElement("div");
  div.innerHTML = html;
  const blocks: string[] = [];

  for (const child of Array.from(div.children)) {
    const el = child as HTMLElement;
    const tag = el.tagName.toLowerCase();

    if (tag === "h1") {
      blocks.push(`# ${serializeInlineMarkdown(el).trim()}`);
    } else if (tag === "h2") {
      blocks.push(`## ${serializeInlineMarkdown(el).trim()}`);
    } else if (tag === "h3") {
      blocks.push(`### ${serializeInlineMarkdown(el).trim()}`);
    } else if (tag === "div" && el.getAttribute("data-type") === "callout") {
      const textLines = (el.innerText || el.textContent || "")
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean);
      blocks.push(["> [!NOTE]", ...textLines.map((l) => `> ${l}`)].join("\n"));
    } else if (tag === "blockquote") {
      const inner = (el.textContent || "")
        .split(/\r?\n/)
        .map((l) => `> ${l.trim()}`)
        .join("\n");
      blocks.push(inner);
    } else if (tag === "pre") {
      const code = el.querySelector("code");
      const langClass = code?.className.match(/language-([a-z0-9_-]+)/i)?.[1] || "";
      blocks.push(`\`\`\`${langClass}\n${(el.textContent || "").trimEnd()}\n\`\`\``);
    } else if (tag === "hr") {
      blocks.push("---");
    } else if (tag === "table") {
      const tbl = serializeTableMarkdown(el);
      if (tbl) blocks.push(tbl);
    } else if (tag === "ul" || tag === "ol") {
      const listMd = serializeListMarkdown(el);
      if (listMd) blocks.push(listMd);
    } else if (tag === "img") {
      const md = serializeInlineMarkdown(el).trim();
      if (md) blocks.push(md);
    } else {
      const md = serializeInlineMarkdown(el).trim();
      if (md) blocks.push(md);
    }
  }
  return blocks.join("\n\n");
}

function escapeHtmlText(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export function buildStandaloneHtml(title: string, bodyHtml: string, forPrint = false): string {
  const safeTitle = escapeHtmlText(title || "Orbit Document");
  const bg = forPrint ? "#ffffff" : "#09090c";
  const fg = forPrint ? "#111827" : "#f5f5f7";
  const muted = forPrint ? "#4b5563" : "#a1a1aa";
  const border = forPrint ? "#d1d5db" : "#222228";
  const surface = forPrint ? "#f9fafb" : "#121216";

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${safeTitle}</title>
<style>
  @page { margin: 18mm; }
  body {
    margin: 0 auto;
    max-width: 72ch;
    padding: ${forPrint ? "0" : "48px 24px"};
    background: ${bg};
    color: ${fg};
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    font-size: 15px;
    line-height: 1.68;
  }
  h1, h2, h3 { line-height: 1.2; margin: 1.3em 0 0.45em; }
  h1 { font-size: 28px; }
  h2 { font-size: 22px; }
  h3 { font-size: 18px; }
  p { margin: 0.65em 0; }
  blockquote { margin: 1em 0; padding-left: 14px; border-left: 3px solid ${border}; color: ${muted}; }
  div[data-type="callout"] {
    margin: 1em 0;
    padding: 12px 14px;
    border-radius: 8px;
    background: ${surface};
    border: 1px solid ${border};
    border-left: 3px solid #2563eb;
  }
  pre {
    padding: 12px 14px;
    border-radius: 8px;
    background: ${surface};
    border: 1px solid ${border};
    overflow-x: auto;
    font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
    font-size: 13px;
  }
  code {
    padding: 1px 5px;
    border-radius: 4px;
    background: ${surface};
    font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
    font-size: 0.9em;
  }
  table {
    width: 100%;
    border-collapse: collapse;
    margin: 1em 0;
  }
  th, td {
    border: 1px solid ${border};
    padding: 8px 10px;
    text-align: left;
    vertical-align: top;
  }
  th { background: ${surface}; font-weight: 600; }
  ul[data-type="taskList"] { list-style: none; padding-left: 0; }
  ul[data-type="taskList"] li { display: flex; align-items: flex-start; gap: 8px; margin: 4px 0; }
  img { max-width: 100%; height: auto; border-radius: 8px; }
  a { color: #2563eb; }
  hr { border: 0; border-top: 1px solid ${border}; margin: 1.5em 0; }
</style>
</head>
<body>
${sanitizeHtml(bodyHtml)}
</body>
</html>`;
}

export function printDocumentToPdf(title: string, bodyHtml: string): void {
  const iframe = document.createElement("iframe");
  iframe.style.position = "fixed";
  iframe.style.right = "0";
  iframe.style.bottom = "0";
  iframe.style.width = "0";
  iframe.style.height = "0";
  iframe.style.border = "0";
  iframe.setAttribute("aria-hidden", "true");
  iframe.setAttribute("sandbox", "allow-modals allow-same-origin");
  document.body.appendChild(iframe);

  const doc = iframe.contentDocument;
  if (!doc) {
    iframe.remove();
    return;
  }
  doc.open();
  doc.write(buildStandaloneHtml(title, bodyHtml, true));
  doc.close();

  const cleanup = () => {
    window.setTimeout(() => iframe.remove(), 800);
  };

  window.setTimeout(() => {
    try {
      iframe.contentWindow?.focus();
      iframe.contentWindow?.print();
    } finally {
      cleanup();
    }
  }, 140);
}

export function readChatEntries(ydoc: Y.Doc): ChatExportEntry[] {
  const arr = ydoc.getArray<ChatExportEntry>("chat");
  return arr.toArray();
}

export function formatChatTranscript(entries: ChatExportEntry[]): string {
  return entries
    .map((m) => {
      const t = new Date(m.ts).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
      return m.system ? `[${t}] * ${m.text}` : `[${t}] ${m.sender}: ${m.text}`;
    })
    .join("\n");
}

export function buildOrbitSnapshot(
  planet: PlanetRecord,
  docHtml: string,
  docMarkdown: string,
  boardElements: unknown[],
  ydoc: Y.Doc,
  includeChat = true
): OrbitSnapshotFile {
  return {
    format: "orbit-planet-snapshot-v1",
    exportedAt: Date.now(),
    planet: {
      title: planet.title,
      description: planet.description,
      category: planet.category,
    },
    docMarkdown,
    docHtml,
    boardElements,
    chat: includeChat ? readChatEntries(ydoc) : undefined,
  };
}

export async function exportAllZipBundle(opts: {
  slug: string;
  docMarkdown: string;
  docHtml: string;
  boardElements: unknown[];
  boardSvgBlob: Blob | null;
  boardPngBlob: Blob | null;
  ydoc: Y.Doc;
  planet: PlanetRecord;
}): Promise<void> {
  const { default: JSZip } = await import("jszip");
  const zip = new JSZip();
  zip.file("document.md", opts.docMarkdown || "# Empty Document\n");
  zip.file("document.html", buildStandaloneHtml(opts.planet.title, opts.docHtml || "<p></p>"));
  zip.file("whiteboard.json", JSON.stringify({ elements: opts.boardElements }, null, 2));
  if (opts.boardSvgBlob) zip.file("whiteboard.svg", opts.boardSvgBlob);
  if (opts.boardPngBlob) zip.file("whiteboard.png", opts.boardPngBlob);

  const chat = readChatEntries(opts.ydoc);
  zip.file("chat.txt", formatChatTranscript(chat));
  zip.file("chat.json", JSON.stringify(chat, null, 2));

  const snapshot = buildOrbitSnapshot(
    opts.planet,
    opts.docHtml,
    opts.docMarkdown,
    opts.boardElements,
    opts.ydoc,
    true
  );
  zip.file(`${opts.slug}.orbit`, JSON.stringify(snapshot, null, 2));

  const blob = await zip.generateAsync({ type: "blob" });
  downloadBlob(`orbit-${opts.slug}-export.zip`, blob, "application/zip");
}

function escapeXml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function inlineHtmlToWordRuns(node: Node, style = { bold: false, italic: false, underline: false, strike: false }): string {
  if (node.nodeType === Node.TEXT_NODE) {
    const t = node.textContent || "";
    if (!t) return "";
    const props: string[] = [];
    if (style.bold) props.push("<w:b/>");
    if (style.italic) props.push("<w:i/>");
    if (style.underline) props.push('<w:u w:val="single"/>');
    if (style.strike) props.push("<w:strike/>");
    const rPr = props.length ? `<w:rPr>${props.join("")}</w:rPr>` : "";
    return `<w:r>${rPr}<w:t xml:space="preserve">${escapeXml(t)}</w:t></w:r>`;
  }
  if (node.nodeType !== Node.ELEMENT_NODE) return "";
  const el = node as HTMLElement;
  const tag = el.tagName.toLowerCase();
  if (tag === "br") return "<w:r><w:br/></w:r>";
  if (tag === "del") return "";
  const nextStyle = {
    bold: style.bold || tag === "strong" || tag === "b",
    italic: style.italic || tag === "em" || tag === "i",
    underline: style.underline || tag === "u",
    strike: style.strike || tag === "s" || tag === "strike",
  };
  return Array.from(el.childNodes)
    .map((ch) => inlineHtmlToWordRuns(ch, nextStyle))
    .join("");
}

function paragraphXml(el: HTMLElement, pStyle?: string): string {
  const runs = inlineHtmlToWordRuns(el) || "<w:r><w:t></w:t></w:r>";
  const pPr = pStyle ? `<w:pPr><w:pStyle w:val="${pStyle}"/></w:pPr>` : "";
  return `<w:p>${pPr}${runs}</w:p>`;
}

export async function buildDocxBlob(title: string, bodyHtml: string): Promise<Blob> {
  const container = document.createElement("div");
  container.innerHTML = bodyHtml || "<p></p>";
  const bodyBlocks: string[] = [];

  for (const child of Array.from(container.children)) {
    const el = child as HTMLElement;
    const tag = el.tagName.toLowerCase();
    if (tag === "h1") {
      bodyBlocks.push(paragraphXml(el, "Heading1"));
    } else if (tag === "h2") {
      bodyBlocks.push(paragraphXml(el, "Heading2"));
    } else if (tag === "h3") {
      bodyBlocks.push(paragraphXml(el, "Heading3"));
    } else if (tag === "ul" || tag === "ol") {
      const items = Array.from(el.querySelectorAll(":scope > li"));
      items.forEach((li, idx) => {
        const prefix = tag === "ol" ? `${idx + 1}. ` : "• ";
        const txt = (li.textContent || "").trim();
        bodyBlocks.push(
          `<w:p><w:r><w:t xml:space="preserve">${escapeXml(prefix + txt)}</w:t></w:r></w:p>`
        );
      });
    } else if (tag === "table") {
      const rows = Array.from(el.querySelectorAll("tr")).map((tr) => {
        const cells = Array.from(tr.children).map((cell) => {
          const runs = inlineHtmlToWordRuns(cell) || "<w:r><w:t></w:t></w:r>";
          return `<w:tc><w:p>${runs}</w:p></w:tc>`;
        });
        return `<w:tr>${cells.join("")}</w:tr>`;
      });
      if (rows.length) {
        bodyBlocks.push(
          `<w:tbl><w:tblPr><w:tblBorders><w:top w:val="single" w:sz="4" w:color="CBD5E1"/><w:bottom w:val="single" w:sz="4" w:color="CBD5E1"/><w:left w:val="single" w:sz="4" w:color="CBD5E1"/><w:right w:val="single" w:sz="4" w:color="CBD5E1"/><w:insideH w:val="single" w:sz="4" w:color="CBD5E1"/><w:insideV w:val="single" w:sz="4" w:color="CBD5E1"/></w:tblBorders></w:tblPr>${rows.join("")}</w:tbl>`
        );
      }
    } else if (tag === "div" && el.getAttribute("data-type") === "page-break") {
      bodyBlocks.push('<w:p><w:r><w:br w:type="page"/></w:r></w:p>');
    } else {
      bodyBlocks.push(paragraphXml(el));
    }
  }

  if (bodyBlocks.length === 0) {
    bodyBlocks.push("<w:p><w:r><w:t></w:t></w:r></w:p>");
  }

  const { default: JSZip } = await import("jszip");
  const zip = new JSZip();
  zip.file(
    "[Content_Types].xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
  <Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
</Types>`
  );
  zip.file(
    "_rels/.rels",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`
  );
  zip.file(
    "word/_rels/document.xml.rels",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`
  );
  zip.file(
    "word/styles.xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>
  <w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:rPr><w:b/><w:sz w:val="44"/></w:rPr></w:style>
  <w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/><w:basedOn w:val="Normal"/><w:rPr><w:b/><w:sz w:val="34"/></w:rPr></w:style>
  <w:style w:type="paragraph" w:styleId="Heading3"><w:name w:val="heading 3"/><w:basedOn w:val="Normal"/><w:rPr><w:b/><w:sz w:val="28"/></w:rPr></w:style>
</w:styles>`
  );
  zip.file(
    "word/document.xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>${escapeXml(title || "Orbit Document")}</w:t></w:r></w:p>
    ${bodyBlocks.join("\n    ")}
    <w:sectPr/>
  </w:body>
</w:document>`
  );

  return await zip.generateAsync({ type: "blob" });
}

export async function parseOrbitSnapshotFile(file: File): Promise<OrbitSnapshotFile> {
  if (file.size > 10 * 1024 * 1024) {
    throw new Error("Snapshot file exceeds 10 MB limit.");
  }
  const text = await file.text();
  const parsed = JSON.parse(text) as Partial<OrbitSnapshotFile>;
  if (!parsed || typeof parsed !== "object" || !parsed.planet || typeof parsed.planet !== "object") {
    throw new Error("Invalid .orbit backup file.");
  }
  const allowedCats = new Set(["engineering", "design", "study", "music"]);
  const rawCat = String(parsed.planet.category || "engineering");
  return {
    format: "orbit-planet-snapshot-v1",
    exportedAt: typeof parsed.exportedAt === "number" ? parsed.exportedAt : Date.now(),
    planet: {
      title: String(parsed.planet.title || "Imported Planet").slice(0, 120),
      description: String(parsed.planet.description || "Restored from .orbit snapshot").slice(0, 600),
      category: (allowedCats.has(rawCat) ? rawCat : "engineering") as PlanetRecord["category"],
    },
    docMarkdown: typeof parsed.docMarkdown === "string" ? parsed.docMarkdown.slice(0, 200_000) : "",
    docHtml: typeof parsed.docHtml === "string" ? sanitizeHtml(parsed.docHtml.slice(0, 300_000)) : "",
    boardElements: Array.isArray(parsed.boardElements) ? parsed.boardElements.slice(0, 2000) : [],
    chat: Array.isArray(parsed.chat) ? parsed.chat.slice(0, 1000) : undefined,
  };
}
