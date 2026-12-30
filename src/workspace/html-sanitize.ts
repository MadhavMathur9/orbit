const BLOCKED_TAGS = new Set([
  "script",
  "iframe",
  "object",
  "embed",
  "applet",
  "form",
  "input",
  "button",
  "textarea",
  "select",
  "meta",
  "link",
  "base",
  "style",
  "svg",
  "math",
  "template",
]);

const SAFE_URL_RE = /^(https?:|mailto:|\/(?!\/)|#)/i;
const SAFE_IMG_DATA_RE = /^data:image\/(png|jpeg|jpg|webp|gif);base64,[a-z0-9+/=\s]+$/i;
const DANGEROUS_CSS_RE = /(expression|javascript:|vbscript:|url\s*\(|@import|behavior\s*:)/i;

export function isSafeHref(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  return SAFE_URL_RE.test(trimmed);
}

export function isSafeImageSrc(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  if (/^https?:\/\//i.test(trimmed)) return true;
  if (trimmed.startsWith("/") && !trimmed.startsWith("//")) return true;
  return SAFE_IMG_DATA_RE.test(trimmed);
}

export function sanitizeHtml(rawHtml: string): string {
  if (!rawHtml || typeof rawHtml !== "string") return "";
  if (typeof DOMParser === "undefined") {
    return rawHtml.replace(/<script[\s\S]*?<\/script>/gi, "");
  }
  const parser = new DOMParser();
  const doc = parser.parseFromString(rawHtml, "text/html");

  const walk = (root: Element): void => {
    const children = Array.from(root.children);
    for (const el of children) {
      const tag = el.tagName.toLowerCase();
      if (BLOCKED_TAGS.has(tag)) {
        el.remove();
        continue;
      }
      for (const attr of Array.from(el.attributes)) {
        const name = attr.name.toLowerCase();
        const val = attr.value;
        if (name.startsWith("on") || name === "srcdoc" || name === "formaction") {
          el.removeAttribute(attr.name);
          continue;
        }
        if (name === "href" && !isSafeHref(val)) {
          el.removeAttribute(attr.name);
          continue;
        }
        if (name === "src" && !isSafeImageSrc(val)) {
          el.removeAttribute(attr.name);
          continue;
        }
        if (name === "style" && DANGEROUS_CSS_RE.test(val)) {
          el.removeAttribute(attr.name);
        }
      }
      walk(el);
    }
  };

  walk(doc.body);
  return doc.body.innerHTML;
}
