import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { EditorContent, useEditor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import Collaboration from "@tiptap/extension-collaboration";
import { Placeholder } from "@tiptap/extensions";
import { TaskItem, TaskList } from "@tiptap/extension-list";
import { Table, TableRow } from "@tiptap/extension-table";
import TextAlign from "@tiptap/extension-text-align";
import { Color, TextStyle } from "@tiptap/extension-text-style";
import Highlight from "@tiptap/extension-highlight";
import * as Y from "yjs";
import type { PlanetRecord } from "../planet-store.ts";
import {
  Callout,
  CommentMark,
  CompactTaskShortcut,
  FontFamilyAndSize,
  LineHeight,
  PageBreak,
  ResizableImage,
  RichTableCell,
  RichTableHeader,
  SubscriptMark,
  SuggestionDeleteMark,
  SuggestionInsertMark,
  SuperscriptMark,
} from "./doc-extensions.ts";
import { DocGeminiBar } from "./DocGeminiBar.tsx";
import {
  DocSideDrawer,
  type DocCommentThread,
  type DocDrawerTab,
  type DocSuggestionEntry,
  type DocVersionSnapshot,
} from "./DocSideDrawer.tsx";
import {
  AlignCenterIcon,
  AlignJustifyIcon,
  AlignLeftIcon,
  AlignRightIcon,
  BoldIcon,
  BulletListIcon,
  CalloutIcon,
  ChevronDownIcon,
  ClearFormatIcon,
  CloseIcon,
  CommentIcon,
  DividerIcon,
  HighlightIcon,
  HistoryIcon,
  ImageIcon,
  IndentIcon,
  InlineCodeIcon,
  ItalicIcon,
  LineSpacingIcon,
  LinkIcon,
  OfflineLocalIcon,
  OrderedListIcon,
  OutdentIcon,
  OutlineIcon,
  PageBreakIcon,
  PageWidthIcon,
  PaintRollerIcon,
  PlusIcon,
  QuoteIcon,
  RedoIcon,
  SearchIcon,
  SparklesIcon,
  StrikeIcon,
  SubscriptIcon,
  SuggestIcon,
  SuperscriptIcon,
  SyncCheckIcon,
  TableIcon,
  TaskListIcon,
  UnderlineIcon,
  UndoIcon,
} from "./doc-icons.tsx";
import { htmlToSimpleMarkdown, printDocumentToPdf } from "./export-import.ts";
import { FontPickerPopover } from "./FontPickerPopover.tsx";
import { extractFontDisplayName, loadGoogleFont, type PublicFontSpec } from "./google-fonts.ts";
import { markdownToRichHtml, stripMarkdownToPlain } from "./markdown-render.ts";
import { OdometerNumber } from "./motion-primitives.tsx";
import type { ConnectionMode } from "./sync-client.ts";

export interface DocExportHandle {
  getMarkdown: () => string;
  getHtml: () => string;
  getText: () => string;
  printPdf: () => void;
  loadMarkdownContent: (mdText: string) => void;
  loadHtmlContent: (html: string) => void;
  insertTextAtEnd: (text: string) => void;
}

interface DocPanelProps {
  ydoc: Y.Doc;
  planet: PlanetRecord;
  liveTitle?: string;
  exportRef: React.MutableRefObject<DocExportHandle | null>;
  connectionMode?: ConnectionMode;
  readOnly?: boolean;
  callsign?: string;
  getBoardElements?: () => unknown[];
  onAiStreamingChange?: (streaming: boolean) => void;
}

type DocFontKind = "sans" | "serif" | "mono";
type DocSizeKind = "sm" | "md" | "lg";
type DocLayoutKind = "focused" | "paged" | "full";
type DocPopoverKind =
  | "block"
  | "fontFamily"
  | "fontSize"
  | "lineHeight"
  | "color"
  | "align"
  | "insert"
  | "link"
  | "image"
  | "mode"
  | null;

interface OutlineEntry {
  level: 1 | 2 | 3;
  text: string;
  pos: number;
  index: number;
}

interface TextMatch {
  from: number;
  to: number;
}

interface CapturedFormat {
  bold: boolean;
  italic: boolean;
  underline: boolean;
  strike: boolean;
  code: boolean;
  superscript: boolean;
  subscript: boolean;
  color: string | null;
  fontFamily: string | null;
  fontSize: string | null;
  highlight: string | null;
  textAlign: string | null;
  lineHeight: string | null;
}

const SLASH_ITEMS = [
  { id: "gemini", label: "Ask Nebula AI", hint: "/ai draft" },
  { id: "h1", label: "Heading 1", hint: "# Section" },
  { id: "h2", label: "Heading 2", hint: "## Subsection" },
  { id: "h3", label: "Heading 3", hint: "### Topic" },
  { id: "bullet", label: "Bullet List", hint: "- Item" },
  { id: "ordered", label: "Numbered List", hint: "1. Item" },
  { id: "task", label: "Checklist", hint: "[] Todo" },
  { id: "table", label: "Table (3x3)", hint: "Structured grid" },
  { id: "callout", label: "Callout", hint: "Highlighted block" },
  { id: "quote", label: "Blockquote", hint: "> Quote" },
  { id: "code", label: "Code Block", hint: "``` Snippet" },
  { id: "image", label: "Image", hint: "Embed or upload" },
  { id: "pageBreak", label: "Page Break", hint: "New page" },
  { id: "hr", label: "Divider", hint: "--- Rule" },
] as const;

const FONT_SIZE_PRESETS = [11, 12, 14, 15, 16, 18, 20, 24, 28, 36, 48] as const;
const LINE_HEIGHT_OPTIONS = ["1.0", "1.15", "1.5", "2.0"] as const;

const HIGHLIGHT_SWATCHES = [
  { label: "None", color: "" },
  { label: "Cobalt", color: "rgba(59, 130, 246, 0.28)" },
  { label: "Silver", color: "rgba(161, 161, 170, 0.22)" },
  { label: "Amber", color: "rgba(245, 158, 11, 0.24)" },
  { label: "Sage", color: "rgba(74, 222, 128, 0.2)" },
  { label: "Rose", color: "rgba(244, 63, 94, 0.24)" },
] as const;

const TEXT_SHADES = [
  { label: "Default", color: "" },
  { label: "White", color: "#FFFFFF" },
  { label: "Muted", color: "#A1A1AA" },
  { label: "Cobalt", color: "#93C5FD" },
  { label: "Amber", color: "#FCD34D" },
  { label: "Sage", color: "#86EFAC" },
  { label: "Rose", color: "#FCA5A5" },
] as const;

const TABLE_CELL_FILLS = [
  { label: "Clear", color: "" },
  { label: "Obsidian", color: "#141418" },
  { label: "Cobalt", color: "rgba(37, 99, 235, 0.16)" },
  { label: "Amber", color: "rgba(245, 158, 11, 0.14)" },
  { label: "Sage", color: "rgba(74, 222, 128, 0.14)" },
  { label: "Rose", color: "rgba(244, 63, 94, 0.14)" },
] as const;

export function DocPanel({
  ydoc,
  planet,
  liveTitle,
  exportRef,
  connectionMode = "p2p-local",
  readOnly = false,
  callsign = "Peer",
  getBoardElements,
  onAiStreamingChange,
}: DocPanelProps) {
  const scrollWrapRef = useRef<HTMLDivElement | null>(null);
  const toolbarRef = useRef<HTMLDivElement | null>(null);
  const imageFileInputRef = useRef<HTMLInputElement | null>(null);

  const [wordCount, setWordCount] = useState(0);
  const [charCount, setCharCount] = useState(0);
  const [outline, setOutline] = useState<OutlineEntry[]>([]);
  const [outlineOpen, setOutlineOpen] = useState(false);
  const [pageLayout, setPageLayout] = useState<DocLayoutKind>("focused");
  const [docFont, setDocFont] = useState<DocFontKind>("sans");
  const [docSize, setDocSize] = useState<DocSizeKind>("md");

  const [docMode, setDocMode] = useState<"editing" | "suggesting">("editing");
  const docModeRef = useRef<"editing" | "suggesting">("editing");
  const readOnlyRef = useRef(readOnly);
  const callsignRef = useRef(callsign);
  const lastSugRef = useRef<{ sugId: string; endPos: number; ts: number }>({
    sugId: "",
    endPos: -1,
    ts: 0,
  });
  docModeRef.current = docMode;
  readOnlyRef.current = readOnly;
  callsignRef.current = callsign;

  const [openPopover, setOpenPopover] = useState<DocPopoverKind>(null);
  const [linkDraft, setLinkDraft] = useState("");
  const [imageDraft, setImageDraft] = useState("");

  const [findOpen, setFindOpen] = useState(false);
  const [findQuery, setFindQuery] = useState("");
  const [replaceQuery, setReplaceQuery] = useState("");
  const [matchIdx, setMatchIdx] = useState(0);
  const findInputRef = useRef<HTMLInputElement | null>(null);

  const [geminiOpen, setGeminiOpen] = useState(false);
  const [drawerTab, setDrawerTab] = useState<DocDrawerTab>(null);
  const [comments, setComments] = useState<DocCommentThread[]>([]);
  const [pendingComment, setPendingComment] = useState<{
    id: string;
    from: number;
    to: number;
    quote: string;
  } | null>(null);
  const [focusedCommentId, setFocusedCommentId] = useState<string | null>(null);
  const [suggestions, setSuggestions] = useState<DocSuggestionEntry[]>([]);
  const [versions, setVersions] = useState<DocVersionSnapshot[]>([]);

  const [capturedFormat, setCapturedFormat] = useState<CapturedFormat | null>(null);

  const [slashState, setSlashState] = useState<{
    open: boolean;
    slashPos: number;
    query: string;
    x: number;
    y: number;
    activeIdx: number;
  }>({ open: false, slashPos: 0, query: "", x: 24, y: 56, activeIdx: 0 });

  const [bubblePos, setBubblePos] = useState<{ open: boolean; x: number; y: number }>({
    open: false,
    x: 0,
    y: 0,
  });

  const [, setSelectionTick] = useState(0);

  const readImageFileToEditor = useCallback(
    (file: File, targetEditor: ReturnType<typeof useEditor>) => {
      if (!targetEditor || !file.type.startsWith("image/") || readOnlyRef.current) return;
      const reader = new FileReader();
      reader.onload = () => {
        const result = typeof reader.result === "string" ? reader.result : "";
        if (result) {
          targetEditor.chain().focus().setImage({ src: result, alt: file.name }).run();
        }
      };
      reader.readAsDataURL(file);
    },
    []
  );

  const editor = useEditor(
    {
      editable: !readOnly,
      extensions: [
        StarterKit.configure({
          undoRedo: false,
          link: {
            openOnClick: false,
            autolink: true,
            HTMLAttributes: { class: "ws-doc-link", rel: "noopener noreferrer" },
          },
        }),
        Collaboration.configure({
          document: ydoc,
          field: "prosemirror",
        }),
        Placeholder.configure({
          placeholder: "Start writing together, or type / for commands...",
        }),
        TaskList,
        TaskItem.configure({ nested: true }),
        CompactTaskShortcut,
        Callout,
        Table.configure({ resizable: true }),
        TableRow,
        RichTableHeader,
        RichTableCell,
        TextAlign.configure({ types: ["heading", "paragraph"] }),
        TextStyle,
        FontFamilyAndSize,
        LineHeight,
        Color,
        Highlight.configure({ multicolor: true }),
        SubscriptMark,
        SuperscriptMark,
        PageBreak,
        ResizableImage.configure({ inline: false, allowBase64: true }),
        CommentMark,
        SuggestionInsertMark,
        SuggestionDeleteMark,
      ],
      editorProps: {
        attributes: {
          class: "ws-tiptap-editor",
          "aria-label": "Collaborative document editor",
        },
        handleTextInput(view, from, to, text) {
          if (readOnlyRef.current || docModeRef.current !== "suggesting") return false;
          const schema = view.state.schema;
          const insType = schema.marks.suggestionInsert;
          const delType = schema.marks.suggestionDelete;
          if (!insType || !delType) return false;

          const now = Date.now();
          const prevSug = lastSugRef.current;
          const canCoalesce =
            from === to &&
            prevSug.sugId &&
            prevSug.endPos === from &&
            now - prevSug.ts < 2500;
          const sugId = canCoalesce
            ? prevSug.sugId
            : `sug-${now.toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
          const author = callsignRef.current || "Peer";
          const insMark = insType.create({ sugId, author });
          const delMark = delType.create({ sugId: `${sugId}-d`, author });

          const tr = view.state.tr;
          if (from < to) {
            tr.addMark(from, to, delMark);
            tr.insertText(text, to);
            tr.addMark(to, to + text.length, insMark);
            lastSugRef.current = { sugId, endPos: to + text.length, ts: now };
          } else {
            tr.insertText(text, from);
            tr.addMark(from, from + text.length, insMark);
            lastSugRef.current = { sugId, endPos: from + text.length, ts: now };
          }
          view.dispatch(tr);
          return true;
        },
        handleKeyDown(view, event) {
          if (readOnlyRef.current || docModeRef.current !== "suggesting") return false;
          if (event.metaKey || event.ctrlKey || event.altKey) return false;
          if (event.key !== "Backspace" && event.key !== "Delete") return false;

          const { from, to, empty } = view.state.selection;
          const schema = view.state.schema;
          const insType = schema.marks.suggestionInsert;
          const delType = schema.marks.suggestionDelete;
          if (!insType || !delType) return false;

          let delFrom = from;
          let delTo = to;
          if (empty) {
            if (event.key === "Backspace") {
              if (from <= 1) return false;
              delFrom = from - 1;
              delTo = from;
            } else {
              if (to >= view.state.doc.content.size - 1) return false;
              delFrom = to;
              delTo = to + 1;
            }
          }

          let onlyOwnInsert = true;
          view.state.doc.nodesBetween(delFrom, delTo, (node) => {
            if (node.isText && !node.marks.some((m) => m.type === insType)) {
              onlyOwnInsert = false;
            }
          });
          if (onlyOwnInsert) return false;

          const sugId = `sug-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
          const tr = view.state.tr.addMark(
            delFrom,
            delTo,
            delType.create({ sugId, author: callsignRef.current || "Peer" })
          );
          view.dispatch(tr);
          return true;
        },
        handleClick(_view, _pos, event) {
          const target = event.target as HTMLElement | null;
          const commentEl = target?.closest?.("[data-comment-id]") as HTMLElement | null;
          const cId = commentEl?.getAttribute("data-comment-id");
          if (cId) {
            setFocusedCommentId(cId);
            setDrawerTab("comments");
          }
          return false;
        },
        handleDrop(_view, event) {
          if (readOnlyRef.current) return false;
          const file = event.dataTransfer?.files?.[0];
          if (file && file.type.startsWith("image/")) {
            event.preventDefault();
            readImageFileToEditor(file, editor);
            return true;
          }
          return false;
        },
        handlePaste(_view, event) {
          if (readOnlyRef.current) return false;
          const items = event.clipboardData?.items;
          if (!items) return false;
          for (const item of Array.from(items)) {
            if (item.type.startsWith("image/")) {
              const file = item.getAsFile();
              if (file) {
                event.preventDefault();
                readImageFileToEditor(file, editor);
                return true;
              }
            }
          }
          return false;
        },
      },
    },
    [ydoc]
  );

  // Sync shared document typography preferences + comments + versions over Yjs
  useEffect(() => {
    const prefs = ydoc.getMap("docPrefs");
    const syncPrefs = () => {
      const f = prefs.get("font");
      const s = prefs.get("size");
      if (f === "sans" || f === "serif" || f === "mono") setDocFont(f);
      if (s === "sm" || s === "md" || s === "lg") setDocSize(s);
    };
    syncPrefs();
    prefs.observe(syncPrefs);

    const commentArr = ydoc.getArray<DocCommentThread>("docComments");
    const syncComments = () => setComments(commentArr.toArray());
    syncComments();
    commentArr.observe(syncComments);

    const versionArr = ydoc.getArray<DocVersionSnapshot>("docVersions");
    const syncVersions = () => setVersions(versionArr.toArray().slice().reverse());
    syncVersions();
    versionArr.observe(syncVersions);

    return () => {
      prefs.unobserve(syncPrefs);
      commentArr.unobserve(syncComments);
      versionArr.unobserve(syncVersions);
    };
  }, [ydoc]);

  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    editor.setEditable(!readOnly);
    if (readOnly) {
      setDocMode("editing");
      setOpenPopover(null);
      setCapturedFormat(null);
      setSlashState((prev) => (prev.open ? { ...prev, open: false } : prev));
      setBubblePos((prev) => (prev.open ? { ...prev, open: false } : prev));
    }
  }, [editor, readOnly]);

  const refreshMetricsOutlineAndSuggestions = useCallback(() => {
    if (!editor || editor.isDestroyed || !editor.state?.schema) return;
    const text = editor.getText();
    const trimmed = text.trim();
    setWordCount(trimmed ? trimmed.split(/\s+/).length : 0);
    setCharCount(text.length);

    const headings: OutlineEntry[] = [];
    const foundSugs = new Map<string, DocSuggestionEntry>();
    let idx = 0;

    editor.state.doc.descendants((node, pos) => {
      if (node.type.name === "heading") {
        const level = Number(node.attrs.level) as 1 | 2 | 3;
        if (level >= 1 && level <= 3) {
          const titleText = node.textContent.trim() || "Untitled heading";
          headings.push({ level, text: titleText, pos, index: idx });
        }
        idx += 1;
      }

      if (node.isText && node.text) {
        for (const mark of node.marks) {
          if (mark.type.name === "suggestionInsert" || mark.type.name === "suggestionDelete") {
            const kind = mark.type.name === "suggestionInsert" ? "insert" : "delete";
            const sugId = String(mark.attrs.sugId || `anon-${pos}`);
            const author = String(mark.attrs.author || "Peer");
            const existing = foundSugs.get(sugId);
            if (existing) {
              existing.text += node.text;
              existing.to = pos + node.text.length;
            } else {
              foundSugs.set(sugId, {
                sugId,
                kind,
                author,
                text: node.text,
                from: pos,
                to: pos + node.text.length,
              });
            }
          }
        }
      }
    });

    setOutline(headings);
    setSuggestions(Array.from(foundSugs.values()));
  }, [editor]);

  const filteredSlashItems = useMemo(() => {
    const q = slashState.query.trim().toLowerCase();
    if (!q) return [...SLASH_ITEMS];
    return SLASH_ITEMS.filter(
      (item) =>
        item.label.toLowerCase().includes(q) || item.hint.toLowerCase().includes(q)
    );
  }, [slashState.query]);

  // Listen to editor updates & selection changes for metrics, outline, bubble menu, paint format, and slash query
  useEffect(() => {
    if (!editor || editor.isDestroyed) return;

    const computeBubble = (): void => {
      if (readOnly) {
        setBubblePos((prev) => (prev.open ? { ...prev, open: false } : prev));
        return;
      }
      const { from, to, empty } = editor.state.selection;
      if (empty || editor.isActive("codeBlock") || editor.isActive("image")) {
        setBubblePos((prev) => (prev.open ? { ...prev, open: false } : prev));
        return;
      }
      const container = scrollWrapRef.current;
      if (!container) return;
      try {
        const cRect = container.getBoundingClientRect();
        const start = editor.view.coordsAtPos(from);
        const end = editor.view.coordsAtPos(to);
        const midX = (start.left + end.right) / 2 - cRect.left;
        const clampedX = Math.max(150, Math.min(container.clientWidth - 150, midX));
        const topY = Math.max(8, start.top - cRect.top + container.scrollTop - 44);
        setBubblePos({ open: true, x: clampedX, y: topY });
      } catch {
        setBubblePos((prev) => (prev.open ? { ...prev, open: false } : prev));
      }
    };

    const onUpdate = (): void => {
      refreshMetricsOutlineAndSuggestions();
      setSelectionTick((t) => t + 1);
    };

    const onSelectionUpdate = (): void => {
      setSelectionTick((t) => t + 1);
      computeBubble();
      if (slashState.open) {
        const { from } = editor.state.selection;
        if (from <= slashState.slashPos) {
          setSlashState((prev) => ({ ...prev, open: false }));
        } else {
          const typed = editor.state.doc.textBetween(slashState.slashPos + 1, from, "\n");
          if (typed.includes("\n") || typed.includes(" ")) {
            setSlashState((prev) => ({ ...prev, open: false }));
          } else {
            setSlashState((prev) => ({ ...prev, query: typed, activeIdx: 0 }));
          }
        }
      }
    };

    refreshMetricsOutlineAndSuggestions();
    const onTx = (): void => setSelectionTick((t) => t + 1);
    editor.on("update", onUpdate);
    editor.on("selectionUpdate", onSelectionUpdate);
    editor.on("transaction", onTx);
    return () => {
      editor.off("update", onUpdate);
      editor.off("selectionUpdate", onSelectionUpdate);
      editor.off("transaction", onTx);
    };
  }, [editor, readOnly, refreshMetricsOutlineAndSuggestions, slashState.open, slashState.slashPos]);

  // Paint format application on pointerup after capturing style
  const applyCapturedFormatIfActive = useCallback(() => {
    if (!capturedFormat || !editor || readOnly) return;
    const { empty } = editor.state.selection;
    if (empty) return;
    const chain = editor.chain().focus().unsetAllMarks();
    if (capturedFormat.bold) chain.setBold();
    if (capturedFormat.italic) chain.setItalic();
    if (capturedFormat.underline) chain.setUnderline();
    if (capturedFormat.strike) chain.setStrike();
    if (capturedFormat.code) chain.setCode();
    if (capturedFormat.superscript) chain.toggleSuperscript();
    if (capturedFormat.subscript) chain.toggleSubscript();
    if (capturedFormat.color) chain.setColor(capturedFormat.color);
    if (capturedFormat.fontFamily) chain.setFontFamily(capturedFormat.fontFamily);
    if (capturedFormat.fontSize) chain.setFontSize(capturedFormat.fontSize);
    if (capturedFormat.highlight) chain.setHighlight({ color: capturedFormat.highlight });
    if (capturedFormat.textAlign) chain.setTextAlign(capturedFormat.textAlign);
    if (capturedFormat.lineHeight) chain.setLineHeight(capturedFormat.lineHeight);
    chain.run();
    setCapturedFormat(null);
  }, [capturedFormat, editor, readOnly]);

  const togglePaintFormat = (): void => {
    if (!editor || readOnly) return;
    if (capturedFormat) {
      setCapturedFormat(null);
      return;
    }
    const textStyleAttrs = editor.getAttributes("textStyle");
    const highlightAttrs = editor.getAttributes("highlight");
    const paraAttrs = editor.getAttributes("paragraph");
    const headAttrs = editor.getAttributes("heading");
    setCapturedFormat({
      bold: editor.isActive("bold"),
      italic: editor.isActive("italic"),
      underline: editor.isActive("underline"),
      strike: editor.isActive("strike"),
      code: editor.isActive("code"),
      superscript: editor.isActive("superscript"),
      subscript: editor.isActive("subscript"),
      color: (textStyleAttrs.color as string) || null,
      fontFamily: (textStyleAttrs.fontFamily as string) || null,
      fontSize: (textStyleAttrs.fontSize as string) || null,
      highlight: (highlightAttrs.color as string) || null,
      textAlign: (paraAttrs.textAlign as string) || (headAttrs.textAlign as string) || null,
      lineHeight: (paraAttrs.lineHeight as string) || (headAttrs.lineHeight as string) || null,
    });
  };

  // Seed starter notes once per brand-new Planet
  useEffect(() => {
    if (!editor || editor.isDestroyed || !planet.starter) return;
    const meta = ydoc.getMap("meta");
    const timer = window.setTimeout(() => {
      if (editor.isDestroyed || meta.get("docSeeded")) return;
      const frag = ydoc.getXmlFragment("prosemirror");
      if (frag.length === 0 && editor.isEmpty) {
        meta.set("docSeeded", true);
        const paras = planet.starter?.docParagraphs
          .map((p) => `<p>${p.replace(/</g, "&lt;")}</p>`)
          .join("");
        const heading = planet.starter?.docHeading
          ? `<h2>${planet.starter.docHeading.replace(/</g, "&lt;")}</h2>`
          : "";
        editor.commands.setContent(`${heading}${paras || ""}`);
      } else {
        meta.set("docSeeded", true);
      }
    }, 220);
    return () => window.clearTimeout(timer);
  }, [editor, ydoc, planet.slug, planet.starter]);

  useEffect(() => {
    exportRef.current = {
      getHtml: () => (!editor || editor.isDestroyed ? "<p></p>" : editor.getHTML()),
      getText: () => (!editor || editor.isDestroyed ? "" : editor.getText()),
      getMarkdown: () =>
        htmlToSimpleMarkdown(!editor || editor.isDestroyed ? "" : editor.getHTML()),
      printPdf: () =>
        printDocumentToPdf(
          planet.title,
          !editor || editor.isDestroyed ? "<p></p>" : editor.getHTML()
        ),
      loadHtmlContent: (html: string) => {
        if (!editor || editor.isDestroyed) return;
        editor.commands.setContent(html || "<p></p>");
      },
      loadMarkdownContent: (mdText: string) => {
        if (!editor || editor.isDestroyed) return;
        editor.commands.setContent(markdownToRichHtml(mdText));
      },
      insertTextAtEnd: (text: string) => {
        if (!editor || editor.isDestroyed || readOnlyRef.current) return;
        const clean = text.trim();
        if (!clean) return;
        const endPos = editor.state.doc.content.size;
        editor.chain().focus().insertContentAt(Math.max(0, endPos - 1), markdownToRichHtml(clean)).run();
      },
    };
  }, [editor, exportRef, planet.title]);

  const applySlashCommand = useCallback(
    (id: (typeof SLASH_ITEMS)[number]["id"]) => {
      if (!editor) return;
      const fromCursor = editor.state.selection.from;
      const delFrom = Math.max(0, slashState.slashPos);
      if (fromCursor > delFrom) {
        editor.chain().focus().deleteRange({ from: delFrom, to: fromCursor }).run();
      }
      setSlashState((prev) => ({ ...prev, open: false, query: "" }));

      if (id === "gemini") {
        setGeminiOpen(true);
        return;
      }

      const chain = editor.chain().focus();
      if (id === "h1") chain.toggleHeading({ level: 1 }).run();
      else if (id === "h2") chain.toggleHeading({ level: 2 }).run();
      else if (id === "h3") chain.toggleHeading({ level: 3 }).run();
      else if (id === "bullet") chain.toggleBulletList().run();
      else if (id === "ordered") chain.toggleOrderedList().run();
      else if (id === "task") chain.toggleTaskList().run();
      else if (id === "table") {
        chain.insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run();
      } else if (id === "callout") chain.toggleCallout().run();
      else if (id === "quote") chain.toggleBlockquote().run();
      else if (id === "code") chain.toggleCodeBlock().run();
      else if (id === "pageBreak") chain.setPageBreak().run();
      else if (id === "hr") chain.setHorizontalRule().run();
      else if (id === "image") {
        setImageDraft("");
        setOpenPopover("image");
      }
    },
    [editor, slashState.slashPos]
  );

  const openLinkPopover = useCallback(() => {
    if (!editor || readOnly) return;
    const prevHref = String(editor.getAttributes("link").href || "");
    setLinkDraft(prevHref);
    setOpenPopover("link");
  }, [editor, readOnly]);

  const startPendingComment = useCallback(() => {
    if (!editor || readOnly) return;
    const { from, to, empty } = editor.state.selection;
    if (empty) return;
    const quote = editor.state.doc.textBetween(from, to, " ").trim();
    if (!quote) return;
    const id = `cmt-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    editor.chain().focus().setCommentMark(id).run();
    setPendingComment({ id, from, to, quote });
    setFocusedCommentId(id);
    setDrawerTab("comments");
    setBubblePos((prev) => ({ ...prev, open: false }));
  }, [editor, readOnly]);

  const handleEditorKeyDown = (e: React.KeyboardEvent<HTMLDivElement>): void => {
    if (!editor) return;

    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "f") {
      e.preventDefault();
      setFindOpen(true);
      window.setTimeout(() => findInputRef.current?.focus(), 20);
      return;
    }

    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k" && !readOnly) {
      e.preventDefault();
      openLinkPopover();
      return;
    }

    if (slashState.open && !readOnly) {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setSlashState((prev) => ({
          ...prev,
          activeIdx: filteredSlashItems.length ? (prev.activeIdx + 1) % filteredSlashItems.length : 0,
        }));
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        setSlashState((prev) => ({
          ...prev,
          activeIdx: filteredSlashItems.length
            ? (prev.activeIdx - 1 + filteredSlashItems.length) % filteredSlashItems.length
            : 0,
        }));
        return;
      }
      if (e.key === "Enter" && filteredSlashItems.length > 0) {
        e.preventDefault();
        const chosen = filteredSlashItems[slashState.activeIdx] || filteredSlashItems[0];
        if (chosen) applySlashCommand(chosen.id);
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        setSlashState((prev) => ({ ...prev, open: false }));
        return;
      }
    }

    if (e.key === "/" && !readOnly && !e.metaKey && !e.ctrlKey && !e.altKey) {
      const { from } = editor.state.selection;
      const beforeChar = from > 1 ? editor.state.doc.textBetween(from - 1, from, "\n") : "";
      const atBlockStart = editor.state.selection.$from.parentOffset === 0;
      if (atBlockStart || beforeChar === " " || beforeChar === "\n") {
        const container = scrollWrapRef.current;
        if (container) {
          try {
            const coords = editor.view.coordsAtPos(from);
            const cRect = container.getBoundingClientRect();
            const x = Math.max(16, Math.min(container.clientWidth - 260, coords.left - cRect.left));
            const y = Math.max(24, coords.bottom - cRect.top + container.scrollTop + 6);
            setSlashState({
              open: true,
              slashPos: from,
              query: "",
              x,
              y,
              activeIdx: 0,
            });
          } catch {
            // ignore
          }
        }
      }
    }

    if (e.key === "Tab" && !readOnly) {
      if (editor.isActive("table")) {
        e.preventDefault();
        if (e.shiftKey) editor.chain().focus().goToPreviousCell().run();
        else editor.chain().focus().goToNextCell().run();
        return;
      }
      if (editor.isActive("listItem") || editor.isActive("taskItem")) {
        e.preventDefault();
        if (e.shiftKey) {
          if (!editor.chain().focus().liftListItem("taskItem").run()) {
            editor.chain().focus().liftListItem("listItem").run();
          }
        } else {
          if (!editor.chain().focus().sinkListItem("taskItem").run()) {
            editor.chain().focus().sinkListItem("listItem").run();
          }
        }
      }
    }
  };

  // Close popovers on outside click
  useEffect(() => {
    if (!openPopover) return;
    const onPointerDown = (e: PointerEvent): void => {
      if (!toolbarRef.current?.contains(e.target as Node)) {
        setOpenPopover(null);
      }
    };
    window.addEventListener("pointerdown", onPointerDown);
    return () => window.removeEventListener("pointerdown", onPointerDown);
  }, [openPopover]);

  // Comment & Suggestion handlers
  const handleAddComment = (text: string): void => {
    if (!pendingComment) return;
    const arr = ydoc.getArray<DocCommentThread>("docComments");
    arr.push([
      {
        id: pendingComment.id,
        quote: pendingComment.quote,
        author: callsign,
        text,
        createdAt: Date.now(),
        resolved: false,
        replies: [],
      },
    ]);
    setPendingComment(null);
  };

  const removeCommentMarkById = (commentId: string): void => {
    if (!editor || editor.isDestroyed) return;
    const markType = editor.state.schema.marks.commentMark;
    if (!markType) return;
    const tr = editor.state.tr;
    editor.state.doc.descendants((node, pos) => {
      if (node.isText && node.marks.some((m) => m.type === markType && m.attrs.commentId === commentId)) {
        tr.removeMark(pos, pos + node.nodeSize, markType);
      }
    });
    editor.view.dispatch(tr);
  };

  const handleCancelPendingComment = (): void => {
    if (pendingComment) removeCommentMarkById(pendingComment.id);
    setPendingComment(null);
  };

  const handleReplyComment = (commentId: string, text: string): void => {
    const arr = ydoc.getArray<DocCommentThread>("docComments");
    const items = arr.toArray();
    const idx = items.findIndex((c) => c.id === commentId);
    if (idx === -1) return;
    const next: DocCommentThread = {
      ...items[idx],
      replies: [
        ...items[idx].replies,
        {
          id: `r-${Date.now().toString(36)}`,
          author: callsign,
          text,
          createdAt: Date.now(),
        },
      ],
    };
    ydoc.transact(() => {
      arr.delete(idx, 1);
      arr.insert(idx, [next]);
    });
  };

  const handleToggleResolveComment = (commentId: string): void => {
    const arr = ydoc.getArray<DocCommentThread>("docComments");
    const items = arr.toArray();
    const idx = items.findIndex((c) => c.id === commentId);
    if (idx === -1) return;
    const nextResolved = !items[idx].resolved;
    ydoc.transact(() => {
      arr.delete(idx, 1);
      arr.insert(idx, [{ ...items[idx], resolved: nextResolved }]);
    });
    if (nextResolved) removeCommentMarkById(commentId);
  };

  const handleDeleteComment = (commentId: string): void => {
    const arr = ydoc.getArray<DocCommentThread>("docComments");
    const idx = arr.toArray().findIndex((c) => c.id === commentId);
    if (idx !== -1) arr.delete(idx, 1);
    removeCommentMarkById(commentId);
  };

  const handleFocusCommentInDoc = (commentId: string): void => {
    setFocusedCommentId(commentId);
    const safeId =
      typeof CSS !== "undefined" && typeof CSS.escape === "function"
        ? CSS.escape(commentId)
        : commentId.replace(/[^a-zA-Z0-9_-]/g, "");
    const el = scrollWrapRef.current?.querySelector(`[data-comment-id="${safeId}"]`);
    el?.scrollIntoView({ behavior: "smooth", block: "center" });
  };

  const resolveSuggestions = (targetSugIds: Set<string> | null, accept: boolean): void => {
    if (!editor || editor.isDestroyed) return;
    const insType = editor.state.schema.marks.suggestionInsert;
    const delType = editor.state.schema.marks.suggestionDelete;
    if (!insType || !delType) return;

    const ops: Array<{ from: number; to: number; kind: "insert" | "delete" }> = [];
    editor.state.doc.descendants((node, pos) => {
      if (!node.isText) return;
      for (const mark of node.marks) {
        if (mark.type === insType || mark.type === delType) {
          const sid = String(mark.attrs.sugId || `anon-${pos}`);
          if (targetSugIds && !targetSugIds.has(sid)) continue;
          ops.push({
            from: pos,
            to: pos + node.nodeSize,
            kind: mark.type === insType ? "insert" : "delete",
          });
        }
      }
    });

    if (ops.length === 0) return;
    const tr = editor.state.tr;
    for (let i = ops.length - 1; i >= 0; i--) {
      const op = ops[i];
      if (op.kind === "insert") {
        if (accept) tr.removeMark(op.from, op.to, insType);
        else tr.delete(op.from, op.to);
      } else {
        if (accept) tr.delete(op.from, op.to);
        else tr.removeMark(op.from, op.to, delType);
      }
    }
    editor.view.dispatch(tr);
  };

  const handleSaveVersion = (label: string): void => {
    if (!editor || editor.isDestroyed) return;
    const arr = ydoc.getArray<DocVersionSnapshot>("docVersions");
    arr.push([
      {
        id: `ver-${Date.now().toString(36)}`,
        label,
        author: callsign,
        createdAt: Date.now(),
        html: editor.getHTML(),
        words: wordCount,
      },
    ]);
  };

  const handleRestoreVersion = (ver: DocVersionSnapshot): void => {
    if (!editor || editor.isDestroyed || readOnly) return;
    editor.commands.setContent(ver.html || "<p></p>");
  };

  // Find & Replace matches calculation
  const findMatches = useMemo<TextMatch[]>(() => {
    if (!editor || editor.isDestroyed || !findQuery.trim()) return [];
    const needle = findQuery.toLowerCase();
    const results: TextMatch[] = [];
    editor.state.doc.descendants((node, pos) => {
      if (!node.isText || !node.text) return;
      const lower = node.text.toLowerCase();
      let idx = lower.indexOf(needle);
      while (idx !== -1) {
        results.push({ from: pos + idx, to: pos + idx + needle.length });
        idx = lower.indexOf(needle, idx + needle.length);
      }
    });
    return results;
  }, [editor, findQuery, wordCount, charCount]);

  const jumpToMatch = (nextIndex: number): void => {
    if (!editor || findMatches.length === 0) return;
    const safeIdx = ((nextIndex % findMatches.length) + findMatches.length) % findMatches.length;
    setMatchIdx(safeIdx);
    const m = findMatches[safeIdx];
    editor.chain().focus().setTextSelection({ from: m.from, to: m.to }).scrollIntoView().run();
  };

  const replaceCurrentMatch = (): void => {
    if (!editor || readOnly || findMatches.length === 0) return;
    const m = findMatches[matchIdx % findMatches.length];
    if (!m) return;
    editor.chain().focus().insertContentAt({ from: m.from, to: m.to }, replaceQuery).run();
  };

  const replaceAllMatches = (): void => {
    if (!editor || readOnly || findMatches.length === 0) return;
    const tr = editor.state.tr;
    for (let i = findMatches.length - 1; i >= 0; i--) {
      const m = findMatches[i];
      tr.insertText(replaceQuery, m.from, m.to);
    }
    editor.view.dispatch(tr);
  };

  const applyLink = (e: React.FormEvent): void => {
    e.preventDefault();
    if (!editor || readOnly) return;
    const trimmed = linkDraft.trim();
    if (!trimmed) {
      editor.chain().focus().unsetLink().run();
    } else if (/^(javascript|data|vbscript):/i.test(trimmed) || trimmed.startsWith("//")) {
      // Reject unsafe URL schemes and protocol-relative URLs
      setOpenPopover(null);
      return;
    } else {
      const href =
        /^(https?:\/\/|mailto:|\/(?!\/))/i.test(trimmed) ? trimmed : `https://${trimmed}`;
      editor.chain().focus().setLink({ href }).run();
    }
    setOpenPopover(null);
  };

  const applyImageUrl = (e: React.FormEvent): void => {
    e.preventDefault();
    if (!editor || readOnly) return;
    const src = imageDraft.trim();
    const isSafe =
      /^https?:\/\//i.test(src) ||
      (src.startsWith("/") && !src.startsWith("//")) ||
      /^data:image\/(png|jpeg|jpg|webp|gif);base64,/i.test(src);
    if (src && isSafe) {
      editor.chain().focus().setImage({ src }).run();
    }
    setImageDraft("");
    setOpenPopover(null);
  };

  const currentBlockLabel = editor?.isActive("heading", { level: 1 })
    ? "H1"
    : editor?.isActive("heading", { level: 2 })
      ? "H2"
      : editor?.isActive("heading", { level: 3 })
        ? "H3"
        : editor?.isActive("callout")
          ? "Callout"
          : editor?.isActive("blockquote")
            ? "Quote"
            : editor?.isActive("codeBlock")
              ? "Code"
              : "Text";

  const activeFontFamilyRaw = String(editor?.getAttributes("textStyle").fontFamily || "");
  const defaultDocFontName =
    docFont === "serif" ? "Newsreader" : docFont === "mono" ? "JetBrains Mono" : "Geist";
  const activeFontLabel = extractFontDisplayName(activeFontFamilyRaw, defaultDocFontName);

  const rawFontSize = String(editor?.getAttributes("textStyle").fontSize || "");
  const parsedFontSize = parseInt(rawFontSize, 10);
  const currentFontSizeNum = Number.isFinite(parsedFontSize)
    ? parsedFontSize
    : docSize === "sm"
      ? 14
      : docSize === "lg"
        ? 17
        : 15;

  const setNumericFontSize = (nextPt: number): void => {
    if (!editor || readOnly) return;
    const clamped = Math.max(8, Math.min(72, nextPt));
    editor.chain().focus().setFontSize(`${clamped}px`).run();
    setSelectionTick((t) => t + 1);
  };

  const selectedText =
    editor && !editor.isDestroyed && !editor.state.selection.empty
      ? editor.state.doc.textBetween(
          editor.state.selection.from,
          editor.state.selection.to,
          "\n"
        )
      : "";

  const activeAlignIcon = editor?.isActive({ textAlign: "center" }) ? (
    <AlignCenterIcon />
  ) : editor?.isActive({ textAlign: "right" }) ? (
    <AlignRightIcon />
  ) : editor?.isActive({ textAlign: "justify" }) ? (
    <AlignJustifyIcon />
  ) : (
    <AlignLeftIcon />
  );

  const openCommentCount = comments.filter((c) => !c.resolved).length;
  const readMinutes = Math.max(1, Math.ceil(wordCount / 200));

  return (
    <div className="ws-panel-inner ws-doc-shell" onKeyDown={handleEditorKeyDown}>
      {/* Rich Google Docs–Style Toolbar */}
      <div className="ws-doc-toolbar" ref={toolbarRef} role="toolbar" aria-label="Document formatting">
        <div className="ws-doc-tb-left">
          <div className="ws-tool-group">
            <button
              type="button"
              className="ws-icon-btn"
              onClick={() => editor?.chain().focus().undo().run()}
              disabled={readOnly}
              title="Undo (Ctrl+Z)"
              aria-label="Undo"
            >
              <UndoIcon />
            </button>
            <button
              type="button"
              className="ws-icon-btn"
              onClick={() => editor?.chain().focus().redo().run()}
              disabled={readOnly}
              title="Redo (Ctrl+Y)"
              aria-label="Redo"
            >
              <RedoIcon />
            </button>
            <button
              type="button"
              className={`ws-icon-btn ${capturedFormat ? "is-active" : ""}`}
              onClick={togglePaintFormat}
              disabled={readOnly}
              title={capturedFormat ? "Paint Format active: select text to apply" : "Paint format"}
              aria-label="Paint format"
            >
              <PaintRollerIcon />
            </button>
          </div>

          <span className="ws-tb-sep" aria-hidden="true" />

          {/* Block Style Dropdown */}
          <div className="ws-tb-drop-wrap">
            <button
              type="button"
              className={`ws-tb-select-btn ${openPopover === "block" ? "is-open" : ""}`}
              onClick={() => setOpenPopover((p) => (p === "block" ? null : "block"))}
              disabled={readOnly}
              title="Block style"
            >
              <span>{currentBlockLabel}</span>
              <ChevronDownIcon size={11} />
            </button>
            {openPopover === "block" && (
              <div className="ws-tb-popover" role="menu">
                <button
                  type="button"
                  className={`ws-pop-item ${currentBlockLabel === "Text" ? "is-active" : ""}`}
                  onClick={() => {
                    editor?.chain().focus().setParagraph().run();
                    setOpenPopover(null);
                  }}
                >
                  <span>Normal text</span>
                  <span className="ws-pop-hint">Body</span>
                </button>
                <button
                  type="button"
                  className={`ws-pop-item ${editor?.isActive("heading", { level: 1 }) ? "is-active" : ""}`}
                  onClick={() => {
                    editor?.chain().focus().toggleHeading({ level: 1 }).run();
                    setOpenPopover(null);
                  }}
                >
                  <span>Heading 1</span>
                  <span className="ws-pop-hint">#</span>
                </button>
                <button
                  type="button"
                  className={`ws-pop-item ${editor?.isActive("heading", { level: 2 }) ? "is-active" : ""}`}
                  onClick={() => {
                    editor?.chain().focus().toggleHeading({ level: 2 }).run();
                    setOpenPopover(null);
                  }}
                >
                  <span>Heading 2</span>
                  <span className="ws-pop-hint">##</span>
                </button>
                <button
                  type="button"
                  className={`ws-pop-item ${editor?.isActive("heading", { level: 3 }) ? "is-active" : ""}`}
                  onClick={() => {
                    editor?.chain().focus().toggleHeading({ level: 3 }).run();
                    setOpenPopover(null);
                  }}
                >
                  <span>Heading 3</span>
                  <span className="ws-pop-hint">###</span>
                </button>
                <div className="ws-menu-divider" />
                <button
                  type="button"
                  className={`ws-pop-item ${editor?.isActive("blockquote") ? "is-active" : ""}`}
                  onClick={() => {
                    editor?.chain().focus().toggleBlockquote().run();
                    setOpenPopover(null);
                  }}
                >
                  <span>Blockquote</span>
                  <QuoteIcon size={13} />
                </button>
                <button
                  type="button"
                  className={`ws-pop-item ${editor?.isActive("callout") ? "is-active" : ""}`}
                  onClick={() => {
                    editor?.chain().focus().toggleCallout().run();
                    setOpenPopover(null);
                  }}
                >
                  <span>Callout</span>
                  <CalloutIcon size={13} />
                </button>
                <button
                  type="button"
                  className={`ws-pop-item ${editor?.isActive("codeBlock") ? "is-active" : ""}`}
                  onClick={() => {
                    editor?.chain().focus().toggleCodeBlock().run();
                    setOpenPopover(null);
                  }}
                >
                  <span>Code block</span>
                  <InlineCodeIcon size={13} />
                </button>
              </div>
            )}
          </div>

          {/* Font Family Dropdown (125+ Google Public Fonts + On-Demand Loader) */}
          <div className="ws-tb-drop-wrap">
            <button
              type="button"
              className={`ws-tb-select-btn ws-tb-font-btn ${openPopover === "fontFamily" ? "is-open" : ""}`}
              onClick={() => setOpenPopover((p) => (p === "fontFamily" ? null : "fontFamily"))}
              disabled={readOnly}
              title="Font family (Google Public Fonts)"
            >
              <span className="ws-tb-font-lbl">{activeFontLabel}</span>
              <ChevronDownIcon size={11} />
            </button>
            {openPopover === "fontFamily" && (
              <FontPickerPopover
                activeFontName={activeFontLabel}
                mode="doc"
                align="left"
                onSelect={(font: PublicFontSpec) => {
                  if (font.isGoogle) {
                    void loadGoogleFont(font.name);
                  }
                  if (editor?.state.selection.empty) {
                    const mapped: DocFontKind =
                      font.category === "serif" ? "serif" : font.category === "mono" ? "mono" : "sans";
                    setDocFont(mapped);
                    ydoc.getMap("docPrefs").set("font", mapped);
                  }
                  editor?.chain().focus().setFontFamily(font.cssValue).run();
                  setOpenPopover(null);
                }}
              />
            )}
          </div>

          {/* Numeric Font Size Stepper */}
          <div className="ws-tb-drop-wrap ws-font-size-stepper">
            <button
              type="button"
              className="ws-size-step-btn"
              onClick={() => setNumericFontSize(currentFontSizeNum - 1)}
              disabled={readOnly}
              title="Decrease font size"
              aria-label="Decrease font size"
            >
              −
            </button>
            <button
              type="button"
              className="ws-size-val-btn"
              onClick={() => setOpenPopover((p) => (p === "fontSize" ? null : "fontSize"))}
              disabled={readOnly}
              title="Font size"
              aria-label="Font size"
            >
              {currentFontSizeNum}
            </button>
            <button
              type="button"
              className="ws-size-step-btn"
              onClick={() => setNumericFontSize(currentFontSizeNum + 1)}
              disabled={readOnly}
              title="Increase font size"
              aria-label="Increase font size"
            >
              +
            </button>
            {openPopover === "fontSize" && (
              <div className="ws-tb-popover ws-pop-sizes" role="menu">
                {FONT_SIZE_PRESETS.map((sz) => (
                  <button
                    key={sz}
                    type="button"
                    className={`ws-pop-item ${currentFontSizeNum === sz ? "is-active" : ""}`}
                    onClick={() => {
                      setNumericFontSize(sz);
                      setOpenPopover(null);
                    }}
                  >
                    <span>{sz}</span>
                  </button>
                ))}
              </div>
            )}
          </div>

          <span className="ws-tb-sep" aria-hidden="true" />

          {/* Inline Marks */}
          <div className="ws-tool-group">
            {(
              [
                { id: "bold", title: "Bold (Ctrl+B)", label: "Bold", Icon: BoldIcon, run: () => editor?.chain().focus().toggleBold().run() },
                { id: "italic", title: "Italic (Ctrl+I)", label: "Italic", Icon: ItalicIcon, run: () => editor?.chain().focus().toggleItalic().run() },
                { id: "underline", title: "Underline (Ctrl+U)", label: "Underline", Icon: UnderlineIcon, run: () => editor?.chain().focus().toggleUnderline().run() },
                { id: "strike", title: "Strikethrough (Ctrl+Shift+S)", label: "Strikethrough", Icon: StrikeIcon, run: () => editor?.chain().focus().toggleStrike().run() },
                { id: "superscript", title: "Superscript (Ctrl+.)", label: "Superscript", Icon: SuperscriptIcon, run: () => editor?.chain().focus().toggleSuperscript().run() },
                { id: "subscript", title: "Subscript (Ctrl+,)", label: "Subscript", Icon: SubscriptIcon, run: () => editor?.chain().focus().toggleSubscript().run() },
                { id: "code", title: "Inline code (Ctrl+E)", label: "Inline code", Icon: InlineCodeIcon, run: () => editor?.chain().focus().toggleCode().run() },
              ] as const
            ).map(({ id, title, label, Icon, run }) => (
              <button
                key={id}
                type="button"
                className={`ws-icon-btn ${editor?.isActive(id) ? "is-active" : ""}`}
                onClick={run}
                disabled={readOnly}
                title={title}
                aria-label={label}
              >
                <Icon />
              </button>
            ))}

            <div className="ws-tb-drop-wrap">
              <button
                type="button"
                className={`ws-icon-btn ${editor?.isActive("highlight") || openPopover === "color" ? "is-active" : ""}`}
                onClick={() => setOpenPopover((p) => (p === "color" ? null : "color"))}
                disabled={readOnly}
                title="Text color and highlight"
                aria-label="Text color and highlight"
              >
                <HighlightIcon />
              </button>
              {openPopover === "color" && (
                <div className="ws-tb-popover ws-pop-wide" role="menu">
                  <div className="ws-pop-label">HIGHLIGHT WASH</div>
                  <div className="ws-swatch-row">
                    {HIGHLIGHT_SWATCHES.map((sw) => (
                      <button
                        key={sw.label}
                        type="button"
                        className="ws-swatch-btn"
                        title={sw.label}
                        style={{ background: sw.color || "transparent" }}
                        onClick={() => {
                          if (!sw.color) editor?.chain().focus().unsetHighlight().run();
                          else editor?.chain().focus().setHighlight({ color: sw.color }).run();
                          setOpenPopover(null);
                        }}
                      >
                        {!sw.color && <CloseIcon size={10} />}
                      </button>
                    ))}
                  </div>
                  <div className="ws-pop-label">TEXT EMPHASIS</div>
                  <div className="ws-swatch-row">
                    {TEXT_SHADES.map((sh) => (
                      <button
                        key={sh.label}
                        type="button"
                        className="ws-swatch-btn is-text-shade"
                        title={sh.label}
                        style={{ color: sh.color || "#F5F5F7" }}
                        onClick={() => {
                          if (!sh.color) editor?.chain().focus().unsetColor().run();
                          else editor?.chain().focus().setColor(sh.color).run();
                          setOpenPopover(null);
                        }}
                      >
                        A
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>

            <button
              type="button"
              className="ws-icon-btn"
              onClick={() => editor?.chain().focus().unsetAllMarks().clearNodes().run()}
              disabled={readOnly}
              title="Clear formatting"
              aria-label="Clear formatting"
            >
              <ClearFormatIcon />
            </button>
          </div>

          <span className="ws-tb-sep" aria-hidden="true" />

          {/* Alignment, Line Spacing & Lists */}
          <div className="ws-tool-group">
            <div className="ws-tb-drop-wrap">
              <button
                type="button"
                className={`ws-icon-btn ${openPopover === "align" ? "is-active" : ""}`}
                onClick={() => setOpenPopover((p) => (p === "align" ? null : "align"))}
                disabled={readOnly}
                title="Text alignment"
                aria-label="Text alignment"
              >
                {activeAlignIcon}
              </button>
              {openPopover === "align" && (
                <div className="ws-tb-popover ws-pop-align-row" role="menu">
                  {(
                    [
                      { id: "left", Icon: AlignLeftIcon, label: "Align left" },
                      { id: "center", Icon: AlignCenterIcon, label: "Align center" },
                      { id: "right", Icon: AlignRightIcon, label: "Align right" },
                      { id: "justify", Icon: AlignJustifyIcon, label: "Justify" },
                    ] as const
                  ).map(({ id, Icon, label }) => (
                    <button
                      key={id}
                      type="button"
                      className={`ws-icon-btn ${editor?.isActive({ textAlign: id }) ? "is-active" : ""}`}
                      onClick={() => {
                        editor?.chain().focus().setTextAlign(id).run();
                        setOpenPopover(null);
                      }}
                      title={label}
                      aria-label={label}
                    >
                      <Icon />
                    </button>
                  ))}
                </div>
              )}
            </div>

            <div className="ws-tb-drop-wrap">
              <button
                type="button"
                className={`ws-icon-btn ${openPopover === "lineHeight" ? "is-active" : ""}`}
                onClick={() => setOpenPopover((p) => (p === "lineHeight" ? null : "lineHeight"))}
                disabled={readOnly}
                title="Line spacing"
                aria-label="Line spacing"
              >
                <LineSpacingIcon />
              </button>
              {openPopover === "lineHeight" && (
                <div className="ws-tb-popover ws-pop-sizes" role="menu">
                  <div className="ws-pop-label">SPACING</div>
                  {LINE_HEIGHT_OPTIONS.map((lh) => (
                    <button
                      key={lh}
                      type="button"
                      className="ws-pop-item"
                      onClick={() => {
                        editor?.chain().focus().setLineHeight(lh).run();
                        setOpenPopover(null);
                      }}
                    >
                      <span>{lh}</span>
                    </button>
                  ))}
                  <div className="ws-menu-divider" />
                  <button
                    type="button"
                    className="ws-pop-item"
                    onClick={() => {
                      editor?.chain().focus().unsetLineHeight().run();
                      setOpenPopover(null);
                    }}
                  >
                    <span>Default</span>
                  </button>
                </div>
              )}
            </div>

            {(
              [
                { id: "bulletList", title: "Bullet list (- )", label: "Bullet list", Icon: BulletListIcon, run: () => editor?.chain().focus().toggleBulletList().run() },
                { id: "orderedList", title: "Numbered list (1. )", label: "Numbered list", Icon: OrderedListIcon, run: () => editor?.chain().focus().toggleOrderedList().run() },
                { id: "taskList", title: "Task checklist ([] )", label: "Task checklist", Icon: TaskListIcon, run: () => editor?.chain().focus().toggleTaskList().run() },
              ] as const
            ).map(({ id, title, label, Icon, run }) => (
              <button
                key={id}
                type="button"
                className={`ws-icon-btn ${editor?.isActive(id) ? "is-active" : ""}`}
                onClick={run}
                disabled={readOnly}
                title={title}
                aria-label={label}
              >
                <Icon />
              </button>
            ))}
            <button
              type="button"
              className="ws-icon-btn"
              onClick={() => {
                if (!editor?.chain().focus().liftListItem("taskItem").run()) {
                  editor?.chain().focus().liftListItem("listItem").run();
                }
              }}
              disabled={readOnly || (!editor?.isActive("listItem") && !editor?.isActive("taskItem"))}
              title="Decrease indent (Shift+Tab)"
              aria-label="Decrease indent"
            >
              <OutdentIcon />
            </button>
            <button
              type="button"
              className="ws-icon-btn"
              onClick={() => {
                if (!editor?.chain().focus().sinkListItem("taskItem").run()) {
                  editor?.chain().focus().sinkListItem("listItem").run();
                }
              }}
              disabled={readOnly || (!editor?.isActive("listItem") && !editor?.isActive("taskItem"))}
              title="Increase indent (Tab)"
              aria-label="Increase indent"
            >
              <IndentIcon />
            </button>
          </div>

          <span className="ws-tb-sep" aria-hidden="true" />

          {/* Insert Menu */}
          <div className="ws-tb-drop-wrap">
            <button
              type="button"
              className={`ws-tb-select-btn ${
                openPopover === "insert" || openPopover === "link" || openPopover === "image"
                  ? "is-open"
                  : ""
              }`}
              onClick={() => setOpenPopover((p) => (p === "insert" ? null : "insert"))}
              disabled={readOnly}
              title="Insert table, link, image, page break, or divider"
              aria-label="Insert block"
            >
              <PlusIcon size={13} />
              <ChevronDownIcon size={10} />
            </button>

            {openPopover === "insert" && (
              <div className="ws-tb-popover" role="menu">
                <button
                  type="button"
                  className="ws-pop-item"
                  onClick={() => {
                    editor?.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run();
                    setOpenPopover(null);
                  }}
                >
                  <span className="ws-pop-icon-lbl"><TableIcon size={13} /> Table (3x3)</span>
                </button>
                <button type="button" className="ws-pop-item" onClick={openLinkPopover}>
                  <span className="ws-pop-icon-lbl"><LinkIcon size={13} /> Link</span>
                  <span className="ws-pop-hint">Ctrl+K</span>
                </button>
                <button
                  type="button"
                  className="ws-pop-item"
                  onClick={() => {
                    setImageDraft("");
                    setOpenPopover("image");
                  }}
                >
                  <span className="ws-pop-icon-lbl"><ImageIcon size={13} /> Image</span>
                </button>
                <button
                  type="button"
                  className="ws-pop-item"
                  onClick={() => {
                    editor?.chain().focus().setPageBreak().run();
                    setOpenPopover(null);
                  }}
                >
                  <span className="ws-pop-icon-lbl"><PageBreakIcon size={13} /> Page break</span>
                </button>
                <button
                  type="button"
                  className="ws-pop-item"
                  onClick={() => {
                    editor?.chain().focus().setHorizontalRule().run();
                    setOpenPopover(null);
                  }}
                >
                  <span className="ws-pop-icon-lbl"><DividerIcon size={13} /> Divider</span>
                  <span className="ws-pop-hint">---</span>
                </button>
              </div>
            )}

            {openPopover === "link" && (
              <form className="ws-tb-popover ws-pop-form" onSubmit={applyLink}>
                <div className="ws-pop-label">HYPERLINK URL</div>
                <input
                  type="text"
                  className="ws-pop-input"
                  placeholder="https://..."
                  value={linkDraft}
                  autoFocus
                  onChange={(e) => setLinkDraft(e.target.value)}
                />
                <div className="ws-pop-form-actions">
                  {editor?.isActive("link") && (
                    <button
                      type="button"
                      className="ws-pop-chip"
                      onClick={() => {
                        editor.chain().focus().unsetLink().run();
                        setOpenPopover(null);
                      }}
                    >
                      Remove
                    </button>
                  )}
                  <button type="submit" className="ws-pop-chip is-primary">
                    Apply
                  </button>
                </div>
              </form>
            )}

            {openPopover === "image" && (
              <form className="ws-tb-popover ws-pop-form" onSubmit={applyImageUrl}>
                <div className="ws-pop-label">IMAGE URL OR UPLOAD</div>
                <input
                  type="url"
                  className="ws-pop-input"
                  placeholder="https://example.com/image.png"
                  value={imageDraft}
                  autoFocus
                  onChange={(e) => setImageDraft(e.target.value)}
                />
                <div className="ws-pop-form-actions">
                  <button
                    type="button"
                    className="ws-pop-chip"
                    onClick={() => imageFileInputRef.current?.click()}
                  >
                    Upload file
                  </button>
                  <button type="submit" className="ws-pop-chip is-primary">
                    Embed
                  </button>
                </div>
                <input
                  ref={imageFileInputRef}
                  type="file"
                  accept="image/*"
                  hidden
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    e.target.value = "";
                    if (f) {
                      readImageFileToEditor(f, editor);
                      setOpenPopover(null);
                    }
                  }}
                />
              </form>
            )}
          </div>
        </div>

        {/* Right-edge Collaboration, Modes, Gemini & Utilities */}
        <div className="ws-doc-tb-right">
          {!readOnly && (
            <div className="ws-tb-drop-wrap">
              <button
                type="button"
                className={`ws-tb-select-btn ws-mode-pill ${
                  docMode === "suggesting" ? "is-suggesting" : ""
                }`}
                onClick={() => setOpenPopover((p) => (p === "mode" ? null : "mode"))}
                title="Switch between Editing and Suggesting (Track Changes)"
              >
                <SuggestIcon size={12} />
                <span>{docMode === "suggesting" ? "Suggesting" : "Editing"}</span>
                <ChevronDownIcon size={10} />
              </button>
              {openPopover === "mode" && (
                <div className="ws-tb-popover ws-pop-right" role="menu">
                  <button
                    type="button"
                    className={`ws-pop-item ${docMode === "editing" ? "is-active" : ""}`}
                    onClick={() => {
                      setDocMode("editing");
                      setOpenPopover(null);
                    }}
                  >
                    <span>Editing</span>
                    <span className="ws-pop-hint">Direct</span>
                  </button>
                  <button
                    type="button"
                    className={`ws-pop-item ${docMode === "suggesting" ? "is-active" : ""}`}
                    onClick={() => {
                      setDocMode("suggesting");
                      setOpenPopover(null);
                    }}
                  >
                    <span>Suggesting</span>
                    <span className="ws-pop-hint">Track edits</span>
                  </button>
                </div>
              )}
            </div>
          )}

          <button
            type="button"
            className={`ws-tb-select-btn ws-gemini-tb-btn ${geminiOpen ? "is-open" : ""}`}
            onClick={() => setGeminiOpen((v) => !v)}
            title="Nebula Writing Assistant"
            aria-label="Nebula Writing Assistant"
          >
            <SparklesIcon size={12} />
            <span>Nebula</span>
          </button>

          <span className="ws-tb-sep" aria-hidden="true" />

          <button
            type="button"
            className={`ws-icon-btn ws-tb-badge-btn ${drawerTab === "comments" ? "is-active" : ""}`}
            onClick={() => setDrawerTab((t) => (t === "comments" ? null : "comments"))}
            title="Comments"
            aria-label="Document comments"
          >
            <CommentIcon />
            {openCommentCount > 0 && <span className="ws-tb-mini-badge">{openCommentCount}</span>}
          </button>

          <button
            type="button"
            className={`ws-icon-btn ws-tb-badge-btn ${drawerTab === "suggestions" ? "is-active" : ""}`}
            onClick={() => setDrawerTab((t) => (t === "suggestions" ? null : "suggestions"))}
            title="Tracked Suggestions"
            aria-label="Tracked suggestions"
          >
            <SuggestIcon />
            {suggestions.length > 0 && (
              <span className="ws-tb-mini-badge">{suggestions.length}</span>
            )}
          </button>

          <button
            type="button"
            className={`ws-icon-btn ${drawerTab === "history" ? "is-active" : ""}`}
            onClick={() => setDrawerTab((t) => (t === "history" ? null : "history"))}
            title="Version history"
            aria-label="Version history"
          >
            <HistoryIcon />
          </button>

          <button
            type="button"
            className={`ws-icon-btn ${outlineOpen ? "is-active" : ""}`}
            onClick={() => setOutlineOpen((o) => !o)}
            title="Document outline"
            aria-label="Document outline"
          >
            <OutlineIcon />
          </button>
          <button
            type="button"
            className={`ws-icon-btn ${findOpen ? "is-active" : ""}`}
            onClick={() => {
              setFindOpen((o) => !o);
              window.setTimeout(() => findInputRef.current?.focus(), 20);
            }}
            title="Find and replace (Ctrl+F)"
            aria-label="Find and replace"
          >
            <SearchIcon />
          </button>
          <button
            type="button"
            className={`ws-icon-btn ${pageLayout !== "focused" ? "is-active" : ""}`}
            onClick={() =>
              setPageLayout((w) =>
                w === "focused" ? "paged" : w === "paged" ? "full" : "focused"
              )
            }
            title={`Page view: ${
              pageLayout === "focused" ? "Focused" : pageLayout === "paged" ? "Pages (A4)" : "Full width"
            }. Click to cycle`}
            aria-label="Cycle page view layout"
          >
            <PageWidthIcon />
          </button>
        </div>
      </div>

      {/* Inline Gemini Doc Assistant */}
      <DocGeminiBar
        open={geminiOpen}
        readOnly={readOnly}
        ydoc={ydoc}
        selectedText={selectedText}
        docTitle={liveTitle || planet.title}
        getDocText={() => (!editor || editor.isDestroyed ? "" : editor.getText())}
        getBoardElements={() => getBoardElements?.() || []}
        onReplaceSelection={(txt) => {
          if (!editor || readOnly) return;
          editor.chain().focus().insertContent(markdownToRichHtml(txt)).run();
        }}
        onInsertAtCursor={(txt) => {
          if (!editor || readOnly) return;
          editor.chain().focus().insertContent(markdownToRichHtml(txt)).run();
        }}
        onInsertAsSuggestion={(txt) => {
          if (!editor || readOnly) return;
          const insType = editor.state.schema.marks.suggestionInsert;
          if (!insType) return;
          const plain = stripMarkdownToPlain(txt);
          if (!plain) return;
          const sugId = `sug-${Date.now().toString(36)}`;
          const { to } = editor.state.selection;
          const tr = editor.state.tr
            .insertText(plain, to)
            .addMark(to, to + plain.length, insType.create({ sugId, author: `${callsign} · AI` }));
          editor.view.dispatch(tr);
        }}
        onStreamingChange={onAiStreamingChange}
        onClose={() => setGeminiOpen(false)}
      />

      {/* Contextual Table Sub-Bar */}
      {!readOnly && editor?.isActive("table") && (
        <div className="ws-doc-ctx-bar" role="toolbar" aria-label="Table controls">
          <span className="ws-mono-meta">TABLE</span>
          {(
            [
              ["+ Row", () => editor.chain().focus().addRowAfter().run()],
              ["- Row", () => editor.chain().focus().deleteRow().run()],
              ["+ Col", () => editor.chain().focus().addColumnAfter().run()],
              ["- Col", () => editor.chain().focus().deleteColumn().run()],
              ["Merge", () => editor.chain().focus().mergeCells().run()],
              ["Split", () => editor.chain().focus().splitCell().run()],
              ["Header", () => editor.chain().focus().toggleHeaderRow().run()],
            ] as const
          ).map(([lbl, run]) => (
            <button key={lbl} type="button" className="ws-ctx-btn" onClick={run}>
              {lbl}
            </button>
          ))}
          <div className="ws-swatch-row" aria-label="Cell fill color">
            {TABLE_CELL_FILLS.map((fill) => (
              <button
                key={fill.label}
                type="button"
                className="ws-swatch-btn ws-cell-swatch"
                title={`Cell fill: ${fill.label}`}
                style={{ background: fill.color || "transparent" }}
                onClick={() =>
                  editor.chain().focus().setCellAttribute("backgroundColor", fill.color || null).run()
                }
              >
                {!fill.color && <CloseIcon size={9} />}
              </button>
            ))}
          </div>
          <button
            type="button"
            className="ws-ctx-btn is-danger"
            onClick={() => editor.chain().focus().deleteTable().run()}
          >
            Delete
          </button>
        </div>
      )}

      {/* Contextual Image Sub-Bar */}
      {!readOnly && editor?.isActive("image") && (
        <div className="ws-doc-ctx-bar" role="toolbar" aria-label="Image controls">
          <span className="ws-mono-meta">IMAGE</span>
          {(["25%", "50%", "75%", "100%"] as const).map((w) => (
            <button
              key={w}
              type="button"
              className={`ws-ctx-btn ${editor.getAttributes("image").width === w ? "is-active" : ""}`}
              onClick={() => editor.chain().focus().updateImageLayout({ width: w }).run()}
            >
              {w}
            </button>
          ))}
          <span className="ws-tb-sep" aria-hidden="true" />
          {(["left", "center", "right"] as const).map((al) => (
            <button
              key={al}
              type="button"
              className={`ws-ctx-btn ${editor.getAttributes("image").align === al ? "is-active" : ""}`}
              onClick={() => editor.chain().focus().updateImageLayout({ align: al }).run()}
            >
              {al}
            </button>
          ))}
          <button
            type="button"
            className="ws-ctx-btn is-danger"
            onClick={() => editor.chain().focus().deleteSelection().run()}
          >
            Remove
          </button>
        </div>
      )}

      {/* Compact Find & Replace Bar */}
      {findOpen && (
        <div className="ws-find-bar">
          <input
            ref={findInputRef}
            type="text"
            className="ws-find-input"
            placeholder="Find in document..."
            value={findQuery}
            onChange={(e) => {
              setFindQuery(e.target.value);
              setMatchIdx(0);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                jumpToMatch(e.shiftKey ? matchIdx - 1 : matchIdx + 1);
              } else if (e.key === "Escape") {
                setFindOpen(false);
              }
            }}
          />
          <span className="ws-find-count">
            {findQuery
              ? `${findMatches.length ? (matchIdx % findMatches.length) + 1 : 0}/${findMatches.length}`
              : "0/0"}
          </span>
          <button
            type="button"
            className="ws-ctx-btn"
            onClick={() => jumpToMatch(matchIdx - 1)}
            disabled={!findMatches.length}
          >
            Prev
          </button>
          <button
            type="button"
            className="ws-ctx-btn"
            onClick={() => jumpToMatch(matchIdx + 1)}
            disabled={!findMatches.length}
          >
            Next
          </button>
          {!readOnly && (
            <>
              <input
                type="text"
                className="ws-find-input"
                placeholder="Replace with..."
                value={replaceQuery}
                onChange={(e) => setReplaceQuery(e.target.value)}
              />
              <button
                type="button"
                className="ws-ctx-btn"
                onClick={replaceCurrentMatch}
                disabled={!findMatches.length}
              >
                Replace
              </button>
              <button
                type="button"
                className="ws-ctx-btn"
                onClick={replaceAllMatches}
                disabled={!findMatches.length}
              >
                All
              </button>
            </>
          )}
          <button
            type="button"
            className="ws-icon-btn"
            onClick={() => setFindOpen(false)}
            aria-label="Close find bar"
          >
            <CloseIcon size={13} />
          </button>
        </div>
      )}

      {/* Main Editor + Outline + Right Comments/Suggestions/History Drawer */}
      <div className="ws-doc-body-wrap">
        {outlineOpen && (
          <aside className="ws-doc-outline" aria-label="Document outline">
            <div className="ws-outline-head">OUTLINE</div>
            {outline.length === 0 ? (
              <p className="ws-outline-empty">
                Add H1, H2, or H3 headings to build a table of contents.
              </p>
            ) : (
              <nav className="ws-outline-list">
                {outline.map((h) => (
                  <button
                    key={`${h.pos}-${h.index}`}
                    type="button"
                    className={`ws-outline-item is-lvl-${h.level}`}
                    onClick={() => {
                      if (!editor) return;
                      editor.chain().focus().setTextSelection(h.pos + 1).run();
                      const domHeadings = scrollWrapRef.current?.querySelectorAll("h1, h2, h3");
                      const target = domHeadings?.[h.index];
                      target?.scrollIntoView({ behavior: "smooth", block: "center" });
                    }}
                  >
                    {h.text}
                  </button>
                ))}
              </nav>
            )}
          </aside>
        )}

        <div
          className={`ws-doc-scroll ${capturedFormat ? "is-paint-format" : ""}`}
          ref={scrollWrapRef}
          onPointerUp={applyCapturedFormatIfActive}
          onClick={() => {
            if (slashState.open) setSlashState((prev) => ({ ...prev, open: false }));
          }}
        >
          <div
            className={`ws-doc-page is-${pageLayout}`}
            data-doc-font={docFont}
            data-doc-size={docSize}
          >
            <EditorContent editor={editor} />
          </div>

          {/* Floating Selection Bubble Menu */}
          {bubblePos.open && !readOnly && (
            <div
              className="ws-bubble-menu"
              style={{ left: `${bubblePos.x}px`, top: `${bubblePos.y}px` }}
              onMouseDown={(e) => e.preventDefault()}
            >
              <button
                type="button"
                className={`ws-icon-btn ${editor?.isActive("bold") ? "is-active" : ""}`}
                onClick={() => editor?.chain().focus().toggleBold().run()}
                title="Bold"
              >
                <BoldIcon size={13} />
              </button>
              <button
                type="button"
                className={`ws-icon-btn ${editor?.isActive("italic") ? "is-active" : ""}`}
                onClick={() => editor?.chain().focus().toggleItalic().run()}
                title="Italic"
              >
                <ItalicIcon size={13} />
              </button>
              <button
                type="button"
                className={`ws-icon-btn ${editor?.isActive("underline") ? "is-active" : ""}`}
                onClick={() => editor?.chain().focus().toggleUnderline().run()}
                title="Underline"
              >
                <UnderlineIcon size={13} />
              </button>
              <button
                type="button"
                className={`ws-icon-btn ${editor?.isActive("code") ? "is-active" : ""}`}
                onClick={() => editor?.chain().focus().toggleCode().run()}
                title="Inline code"
              >
                <InlineCodeIcon size={13} />
              </button>
              <button
                type="button"
                className={`ws-icon-btn ${editor?.isActive("link") ? "is-active" : ""}`}
                onClick={openLinkPopover}
                title="Link"
              >
                <LinkIcon size={13} />
              </button>
              <button
                type="button"
                className={`ws-icon-btn ${editor?.isActive("highlight") ? "is-active" : ""}`}
                onClick={() =>
                  editor
                    ?.chain()
                    .focus()
                    .toggleHighlight({ color: "rgba(59, 130, 246, 0.28)" })
                    .run()
                }
                title="Highlight"
              >
                <HighlightIcon size={13} />
              </button>
              <button
                type="button"
                className="ws-icon-btn"
                onClick={startPendingComment}
                title="Add comment"
              >
                <CommentIcon size={13} />
              </button>
              <button
                type="button"
                className="ws-ctx-btn is-active"
                onClick={() => setGeminiOpen(true)}
                title="Ask Nebula about selection"
              >
                <SparklesIcon size={11} />
              </button>
            </div>
          )}

          {/* Slash Command Palette */}
          {slashState.open && !readOnly && (
            <div
              className="ws-slash-menu"
              style={{ left: `${slashState.x}px`, top: `${slashState.y}px` }}
              role="menu"
              aria-label="Insert block"
            >
              <div className="ws-slash-title">
                INSERT BLOCK {slashState.query ? `· "${slashState.query}"` : ""}
              </div>
              {filteredSlashItems.length === 0 ? (
                <div className="ws-slash-empty">No matching blocks</div>
              ) : (
                filteredSlashItems.map((item, idx) => (
                  <button
                    key={item.id}
                    type="button"
                    className={`ws-slash-item ${idx === slashState.activeIdx ? "is-selected" : ""}`}
                    onMouseEnter={() => setSlashState((prev) => ({ ...prev, activeIdx: idx }))}
                    onClick={(e) => {
                      e.stopPropagation();
                      applySlashCommand(item.id);
                    }}
                  >
                    <span>{item.label}</span>
                    <span className="ws-slash-hint">{item.hint}</span>
                  </button>
                ))
              )}
            </div>
          )}
        </div>

        <DocSideDrawer
          tab={drawerTab}
          readOnly={readOnly}
          comments={comments}
          pendingQuote={pendingComment?.quote || ""}
          focusedCommentId={focusedCommentId}
          suggestions={suggestions}
          versions={versions}
          onSwitchTab={setDrawerTab}
          onAddComment={handleAddComment}
          onCancelPendingComment={handleCancelPendingComment}
          onReplyComment={handleReplyComment}
          onToggleResolveComment={handleToggleResolveComment}
          onDeleteComment={handleDeleteComment}
          onFocusCommentInDoc={handleFocusCommentInDoc}
          onAcceptSuggestion={(sugId) => resolveSuggestions(new Set([sugId]), true)}
          onRejectSuggestion={(sugId) => resolveSuggestions(new Set([sugId]), false)}
          onAcceptAllSuggestions={() => resolveSuggestions(null, true)}
          onRejectAllSuggestions={() => resolveSuggestions(null, false)}
          onSaveVersion={handleSaveVersion}
          onRestoreVersion={handleRestoreVersion}
        />
      </div>

      {/* Quiet Document Status Footer */}
      <footer className="ws-doc-footer">
        <span>
          <OdometerNumber value={wordCount} /> WORDS · <OdometerNumber value={charCount} /> CHARS · ~
          <OdometerNumber value={readMinutes} /> MIN READ ·{" "}
          {readOnly ? "VIEW ONLY" : docMode === "suggesting" ? "SUGGESTING" : "EDITING"}
        </span>
        <span
          className={`ws-doc-sync-state ${connectionMode === "offline" ? "is-offline" : "is-synced"}`}
          title={
            connectionMode === "offline"
              ? "Changes stored locally in this browser"
              : "Document is saved locally and synced live with room peers"
          }
        >
          {connectionMode === "offline" ? <OfflineLocalIcon size={12} /> : <SyncCheckIcon size={12} />}
          <span>{connectionMode === "offline" ? "Saved locally" : "Saved · Live"}</span>
        </span>
      </footer>
    </div>
  );
}
