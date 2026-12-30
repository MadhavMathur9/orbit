function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function formatInlineMarkdown(escapedLine: string): string {
  const codeSpans: string[] = [];
  let text = escapedLine.replace(/`([^`\n]+)`/g, (_m, code: string) => {
    const idx = codeSpans.length;
    codeSpans.push(`<code>${code}</code>`);
    return `\u0000CODE${idx}\u0000`;
  });

  text = text.replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>");
  text = text.replace(/__([^_\n]+)__/g, "<strong>$1</strong>");
  text = text.replace(/~~([^~\n]+)~~/g, "<s>$1</s>");
  text = text.replace(/(^|[\s(])\*([^*\n]+)\*(?=$|[\s).,!?:;])/g, "$1<em>$2</em>");

  return text.replace(/\u0000CODE(\d+)\u0000/g, (_m, idxStr: string) => {
    return codeSpans[Number(idxStr)] || "";
  });
}

/**
 * Converts Gemini/Markdown output into clean, XSS-escaped HTML suitable
 * for both direct preview rendering and Tiptap `insertContent(...)`.
 */
export function markdownToRichHtml(md: string): string {
  const raw = (md || "").replace(/\r\n/g, "\n").trim();
  if (!raw) return "<p></p>";

  const codeBlocks: string[] = [];
  const withoutFences = raw.replace(/```([a-z0-9_-]*)\n?([\s\S]*?)```/gi, (_m, _lang: string, body: string) => {
    const idx = codeBlocks.length;
    codeBlocks.push(`<pre><code>${escapeHtml(body.trimEnd())}</code></pre>`);
    return `\n\u0000PRE${idx}\u0000\n`;
  });

  const lines = withoutFences.split("\n");
  const out: string[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i += 1;
      continue;
    }

    const preMatch = /^\u0000PRE(\d+)\u0000$/.exec(trimmed);
    if (preMatch) {
      out.push(codeBlocks[Number(preMatch[1])] || "");
      i += 1;
      continue;
    }

    if (/^(-{3,}|\*{3,})$/.test(trimmed)) {
      out.push("<hr />");
      i += 1;
      continue;
    }

    const headingMatch = /^(#{1,4})\s+(.+)$/.exec(trimmed);
    if (headingMatch) {
      const lvl = Math.min(3, headingMatch[1].length);
      out.push(`<h${lvl}>${formatInlineMarkdown(escapeHtml(headingMatch[2]))}</h${lvl}>`);
      i += 1;
      continue;
    }

    if (/^>\s?/.test(trimmed)) {
      const quoteLines: string[] = [];
      while (i < lines.length && /^>\s?/.test(lines[i].trim())) {
        quoteLines.push(formatInlineMarkdown(escapeHtml(lines[i].trim().replace(/^>\s?/, ""))));
        i += 1;
      }
      out.push(`<blockquote><p>${quoteLines.join("<br/>")}</p></blockquote>`);
      continue;
    }

    if (/^(?:[-*•])\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^(?:[-*•])\s+/.test(lines[i].trim())) {
        const content = lines[i].trim().replace(/^(?:[-*•])\s+/, "");
        items.push(`<li><p>${formatInlineMarkdown(escapeHtml(content))}</p></li>`);
        i += 1;
      }
      out.push(`<ul>${items.join("")}</ul>`);
      continue;
    }

    if (/^\d+\.\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^\d+\.\s+/.test(lines[i].trim())) {
        const content = lines[i].trim().replace(/^\d+\.\s+/, "");
        items.push(`<li><p>${formatInlineMarkdown(escapeHtml(content))}</p></li>`);
        i += 1;
      }
      out.push(`<ol>${items.join("")}</ol>`);
      continue;
    }

    const paraLines: string[] = [];
    while (i < lines.length) {
      const cur = lines[i].trim();
      if (
        !cur ||
        /^\u0000PRE\d+\u0000$/.test(cur) ||
        /^(-{3,}|\*{3,})$/.test(cur) ||
        /^(#{1,4})\s+/.test(cur) ||
        /^>\s?/.test(cur) ||
        /^(?:[-*•])\s+/.test(cur) ||
        /^\d+\.\s+/.test(cur)
      ) {
        break;
      }
      paraLines.push(formatInlineMarkdown(escapeHtml(cur)));
      i += 1;
    }
    if (paraLines.length > 0) {
      out.push(`<p>${paraLines.join("<br/>")}</p>`);
    }
  }

  return out.length ? out.join("") : "<p></p>";
}

/** Strips basic Markdown tokens when inserting plain tracked-suggestion spans. */
export function stripMarkdownToPlain(md: string): string {
  return (md || "")
    .replace(/```[a-z0-9_-]*\n?/gi, "")
    .replace(/```/g, "")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/__([^_]+)__/g, "$1")
    .replace(/~~([^~]+)~~/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .trim();
}
