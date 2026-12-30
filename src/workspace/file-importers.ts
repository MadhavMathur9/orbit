function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function stripExt(name: string): string {
  return name.replace(/\.[a-z0-9]+$/i, "").trim() || "Imported File";
}

export async function importDocxToHtml(file: File): Promise<{ title: string; html: string }> {
  const mammoth = await import("mammoth");
  const buffer = await file.arrayBuffer();
  const res = await mammoth.convertToHtml({ arrayBuffer: buffer });
  return {
    title: stripExt(file.name),
    html: res.value && res.value.trim() ? res.value : "<p></p>",
  };
}

interface PdfTextItem {
  str: string;
  transform: number[];
  height?: number;
}

export async function importPdfToHtml(file: File): Promise<{ title: string; html: string }> {
  const [pdfjs, workerMod] = await Promise.all([
    import("pdfjs-dist"),
    import("pdfjs-dist/build/pdf.worker.min.mjs?url"),
  ]);
  pdfjs.GlobalWorkerOptions.workerSrc = workerMod.default;

  const buffer = new Uint8Array(await file.arrayBuffer());
  const doc = await pdfjs.getDocument({ data: buffer }).promise;

  const htmlParts: string[] = [];
  let promotedTitle = false;

  for (let p = 1; p <= doc.numPages; p++) {
    const page = await doc.getPage(p);
    const content = await page.getTextContent();
    const rawItems = content.items as unknown as PdfTextItem[];

    const lines: Array<{ y: number; text: string; size: number }> = [];
    for (const item of rawItems) {
      if (!item || typeof item.str !== "string" || !item.str.trim()) continue;
      const y = Math.round((item.transform?.[5] ?? 0) / 3) * 3;
      const size = Math.abs(item.transform?.[3] ?? item.height ?? 11) || 11;
      const prev = lines[lines.length - 1];
      if (prev && Math.abs(prev.y - y) <= 3) {
        prev.text += (prev.text.endsWith(" ") || item.str.startsWith(" ") ? "" : " ") + item.str;
        prev.size = Math.max(prev.size, size);
      } else {
        lines.push({ y, text: item.str.trim(), size });
      }
    }

    if (lines.length === 0) continue;

    const sortedSizes = lines.map((l) => l.size).sort((a, b) => a - b);
    const medianSize = sortedSizes[Math.floor(sortedSizes.length / 2)] || 11;

    if (doc.numPages > 1 && p > 1) {
      htmlParts.push("<hr>");
    }

    let paraBuffer: string[] = [];
    const flushPara = () => {
      if (paraBuffer.length) {
        htmlParts.push(`<p>${escapeHtml(paraBuffer.join(" "))}</p>`);
        paraBuffer = [];
      }
    };

    for (const line of lines) {
      const clean = line.text.replace(/\s+/g, " ").trim();
      if (!clean) continue;

      if (line.size >= medianSize * 1.24 && clean.length <= 120) {
        flushPara();
        if (!promotedTitle && p === 1 && line.size >= medianSize * 1.45) {
          promotedTitle = true;
          htmlParts.push(`<h1>${escapeHtml(clean)}</h1>`);
        } else {
          htmlParts.push(`<h2>${escapeHtml(clean)}</h2>`);
        }
      } else if (/^([•●▪◦\-*]|\d+\.)\s+/.test(clean)) {
        flushPara();
        htmlParts.push(`<p>${escapeHtml(clean)}</p>`);
      } else {
        paraBuffer.push(clean);
      }
    }
    flushPara();
  }

  return {
    title: stripExt(file.name),
    html: htmlParts.length ? htmlParts.join("") : "<p>(No extractable text found in PDF)</p>",
  };
}

export async function importExcalidrawFile(
  file: File
): Promise<{ title: string; elements: unknown[] }> {
  const raw = await file.text();
  const parsed = JSON.parse(raw) as {
    elements?: unknown[];
    appState?: { name?: string };
    planet?: { title?: string };
  };
  if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.elements)) {
    throw new Error("Invalid .excalidraw file: missing elements array.");
  }
  const activeElements = parsed.elements.filter(
    (el) => el && typeof el === "object" && !(el as { isDeleted?: boolean }).isDeleted
  );
  return {
    title: parsed.appState?.name || parsed.planet?.title || stripExt(file.name),
    elements: activeElements,
  };
}
