import { Extension, Mark, Node, mergeAttributes, wrappingInputRule } from "@tiptap/core";
import Image from "@tiptap/extension-image";
import { TableCell, TableHeader } from "@tiptap/extension-table";

declare module "@tiptap/core" {
  interface Commands<ReturnType> {
    callout: {
      setCallout: () => ReturnType;
      toggleCallout: () => ReturnType;
      unsetCallout: () => ReturnType;
    };
    fontFamilyAndSize: {
      setFontFamily: (fontFamily: string) => ReturnType;
      unsetFontFamily: () => ReturnType;
      setFontSize: (fontSize: string) => ReturnType;
      unsetFontSize: () => ReturnType;
    };
    lineHeight: {
      setLineHeight: (lineHeight: string) => ReturnType;
      unsetLineHeight: () => ReturnType;
    };
    subscriptMark: {
      toggleSubscript: () => ReturnType;
    };
    superscriptMark: {
      toggleSuperscript: () => ReturnType;
    };
    pageBreak: {
      setPageBreak: () => ReturnType;
    };
    resizableImage: {
      updateImageLayout: (attrs: { width?: string; align?: "left" | "center" | "right" }) => ReturnType;
    };
    richTableCell: {
      setCellBackground: (color: string | null) => ReturnType;
    };
    commentMark: {
      setCommentMark: (commentId: string) => ReturnType;
      unsetCommentMark: (commentId: string) => ReturnType;
    };
  }
}

export const Callout = Node.create({
  name: "callout",
  group: "block",
  content: "block+",
  defining: true,

  parseHTML() {
    return [{ tag: 'div[data-type="callout"]' }];
  },

  renderHTML({ HTMLAttributes }) {
    return [
      "div",
      mergeAttributes(HTMLAttributes, {
        "data-type": "callout",
        class: "ws-doc-callout",
      }),
      0,
    ];
  },

  addCommands() {
    return {
      setCallout:
        () =>
        ({ commands }) =>
          commands.wrapIn(this.name),
      toggleCallout:
        () =>
        ({ commands }) =>
          commands.toggleWrap(this.name),
      unsetCallout:
        () =>
        ({ commands }) =>
          commands.lift(this.name),
    };
  },

  addKeyboardShortcuts() {
    return {
      "Mod-Shift-c": () => this.editor.commands.toggleCallout(),
    };
  },
});

/** Adds `[] ` input rule so users can quickly start a checklist with `[] `. */
export const CompactTaskShortcut = Extension.create({
  name: "compactTaskShortcut",

  addInputRules() {
    const taskItemType = this.editor.schema.nodes.taskItem;
    if (!taskItemType) return [];
    return [
      wrappingInputRule({
        find: /^\s*\[\]\s$/,
        type: taskItemType,
        getAttributes: () => ({ checked: false }),
      }),
    ];
  },
});

/** Adds selection-level fontFamily & fontSize marks on TextStyle. */
export const FontFamilyAndSize = Extension.create({
  name: "fontFamilyAndSize",

  addGlobalAttributes() {
    return [
      {
        types: ["textStyle"],
        attributes: {
          fontFamily: {
            default: null,
            parseHTML: (el) => el.style.fontFamily || null,
            renderHTML: (attrs) =>
              attrs.fontFamily ? { style: `font-family: ${attrs.fontFamily}` } : {},
          },
          fontSize: {
            default: null,
            parseHTML: (el) => el.style.fontSize || null,
            renderHTML: (attrs) =>
              attrs.fontSize ? { style: `font-size: ${attrs.fontSize}` } : {},
          },
        },
      },
    ];
  },

  addCommands() {
    return {
      setFontFamily:
        (fontFamily: string) =>
        ({ chain }) =>
          chain().setMark("textStyle", { fontFamily }).run(),
      unsetFontFamily:
        () =>
        ({ chain }) =>
          chain().setMark("textStyle", { fontFamily: null }).removeEmptyTextStyle().run(),
      setFontSize:
        (fontSize: string) =>
        ({ chain }) =>
          chain().setMark("textStyle", { fontSize }).run(),
      unsetFontSize:
        () =>
        ({ chain }) =>
          chain().setMark("textStyle", { fontSize: null }).removeEmptyTextStyle().run(),
    };
  },
});

/** Adds line-height control on paragraphs and headings. */
export const LineHeight = Extension.create({
  name: "lineHeight",

  addGlobalAttributes() {
    return [
      {
        types: ["paragraph", "heading"],
        attributes: {
          lineHeight: {
            default: null,
            parseHTML: (el) => el.style.lineHeight || null,
            renderHTML: (attrs) =>
              attrs.lineHeight ? { style: `line-height: ${attrs.lineHeight}` } : {},
          },
        },
      },
    ];
  },

  addCommands() {
    return {
      setLineHeight:
        (lineHeight: string) =>
        ({ commands }) => {
          const pOk = commands.updateAttributes("paragraph", { lineHeight });
          const hOk = commands.updateAttributes("heading", { lineHeight });
          return pOk || hOk;
        },
      unsetLineHeight:
        () =>
        ({ commands }) => {
          const pOk = commands.resetAttributes("paragraph", "lineHeight");
          const hOk = commands.resetAttributes("heading", "lineHeight");
          return pOk || hOk;
        },
    };
  },
});

export const SubscriptMark = Mark.create({
  name: "subscript",
  excludes: "superscript",

  parseHTML() {
    return [{ tag: "sub" }];
  },

  renderHTML({ HTMLAttributes }) {
    return ["sub", mergeAttributes(HTMLAttributes), 0];
  },

  addCommands() {
    return {
      toggleSubscript:
        () =>
        ({ commands }) =>
          commands.toggleMark(this.name),
    };
  },

  addKeyboardShortcuts() {
    return {
      "Mod-,": () => this.editor.commands.toggleSubscript(),
    };
  },
});

export const SuperscriptMark = Mark.create({
  name: "superscript",
  excludes: "subscript",

  parseHTML() {
    return [{ tag: "sup" }];
  },

  renderHTML({ HTMLAttributes }) {
    return ["sup", mergeAttributes(HTMLAttributes), 0];
  },

  addCommands() {
    return {
      toggleSuperscript:
        () =>
        ({ commands }) =>
          commands.toggleMark(this.name),
    };
  },

  addKeyboardShortcuts() {
    return {
      "Mod-.": () => this.editor.commands.toggleSuperscript(),
    };
  },
});

export const PageBreak = Node.create({
  name: "pageBreak",
  group: "block",
  atom: true,

  parseHTML() {
    return [{ tag: 'div[data-type="page-break"]' }];
  },

  renderHTML({ HTMLAttributes }) {
    return [
      "div",
      mergeAttributes(HTMLAttributes, {
        "data-type": "page-break",
        class: "ws-doc-page-break",
      }),
      ["span", {}, "PAGE BREAK"],
    ];
  },

  addCommands() {
    return {
      setPageBreak:
        () =>
        ({ chain }) =>
          chain().insertContent({ type: this.name }).run(),
    };
  },
});

export const ResizableImage = Image.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      width: {
        default: "100%",
        parseHTML: (el) => el.getAttribute("data-width") || el.style.width || "100%",
        renderHTML: (attrs) => ({
          "data-width": attrs.width || "100%",
          style: `width: ${attrs.width || "100%"}`,
        }),
      },
      align: {
        default: "center",
        parseHTML: (el) => el.getAttribute("data-align") || "center",
        renderHTML: (attrs) => ({
          "data-align": attrs.align || "center",
        }),
      },
    };
  },

  addCommands() {
    return {
      ...this.parent?.(),
      updateImageLayout:
        (attrs) =>
        ({ commands }) =>
          commands.updateAttributes("image", attrs),
    };
  },
});

export const RichTableCell = TableCell.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      backgroundColor: {
        default: null,
        parseHTML: (el) => el.style.backgroundColor || null,
        renderHTML: (attrs) =>
          attrs.backgroundColor ? { style: `background-color: ${attrs.backgroundColor}` } : {},
      },
    };
  },
});

export const RichTableHeader = TableHeader.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      backgroundColor: {
        default: null,
        parseHTML: (el) => el.style.backgroundColor || null,
        renderHTML: (attrs) =>
          attrs.backgroundColor ? { style: `background-color: ${attrs.backgroundColor}` } : {},
      },
    };
  },
});

export const CommentMark = Mark.create({
  name: "commentMark",
  inclusive: false,
  spanning: true,

  addAttributes() {
    return {
      commentId: {
        default: null,
        parseHTML: (el) => el.getAttribute("data-comment-id"),
        renderHTML: (attrs) =>
          attrs.commentId
            ? { "data-comment-id": attrs.commentId, class: "ws-doc-comment-mark" }
            : {},
      },
    };
  },

  parseHTML() {
    return [{ tag: "span[data-comment-id]" }];
  },

  renderHTML({ HTMLAttributes }) {
    return ["span", mergeAttributes(HTMLAttributes), 0];
  },

  addCommands() {
    return {
      setCommentMark:
        (commentId: string) =>
        ({ commands }) =>
          commands.setMark(this.name, { commentId }),
      unsetCommentMark:
        () =>
        ({ commands }) =>
          commands.unsetMark(this.name),
    };
  },
});

export const SuggestionInsertMark = Mark.create({
  name: "suggestionInsert",
  inclusive: false,
  excludes: "suggestionDelete",

  addAttributes() {
    return {
      sugId: {
        default: null,
        parseHTML: (el) => el.getAttribute("data-sug-id"),
        renderHTML: (attrs) => (attrs.sugId ? { "data-sug-id": attrs.sugId } : {}),
      },
      author: {
        default: "Peer",
        parseHTML: (el) => el.getAttribute("data-sug-author") || "Peer",
        renderHTML: (attrs) => ({ "data-sug-author": attrs.author || "Peer" }),
      },
    };
  },

  parseHTML() {
    return [{ tag: "ins[data-sug-id]" }];
  },

  renderHTML({ HTMLAttributes }) {
    return [
      "ins",
      mergeAttributes(HTMLAttributes, { class: "ws-sug-ins" }),
      0,
    ];
  },
});

export const SuggestionDeleteMark = Mark.create({
  name: "suggestionDelete",
  inclusive: false,
  excludes: "suggestionInsert",

  addAttributes() {
    return {
      sugId: {
        default: null,
        parseHTML: (el) => el.getAttribute("data-sug-id"),
        renderHTML: (attrs) => (attrs.sugId ? { "data-sug-id": attrs.sugId } : {}),
      },
      author: {
        default: "Peer",
        parseHTML: (el) => el.getAttribute("data-sug-author") || "Peer",
        renderHTML: (attrs) => ({ "data-sug-author": attrs.author || "Peer" }),
      },
    };
  },

  parseHTML() {
    return [{ tag: "del[data-sug-id]" }];
  },

  renderHTML({ HTMLAttributes }) {
    return [
      "del",
      mergeAttributes(HTMLAttributes, { class: "ws-sug-del" }),
      0,
    ];
  },
});
