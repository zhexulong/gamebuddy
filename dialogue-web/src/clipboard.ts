export type ClipboardLike = Readonly<{
  writeText(text: string): Promise<void>;
}>;

export type ClipboardCopyOptions = Readonly<{
  clipboard?: ClipboardLike | null;
  document?: Document | null;
}>;

function copyThroughSelection(text: string, doc: Document | null): boolean {
  if (doc === null || typeof doc.createElement !== "function" || doc.body === null) return false;
  let field: HTMLTextAreaElement | null = null;
  try {
    field = doc.createElement("textarea");
    field.value = text;
    field.setAttribute("readonly", "");
    field.style.position = "fixed";
    field.style.inset = "0 auto auto 0";
    field.style.opacity = "0";
    doc.body.append(field);
    field.select();
    return typeof doc.execCommand === "function" && doc.execCommand("copy") === true;
  } catch {
    return false;
  } finally {
    try {
      field?.remove();
    } catch {
      // A detached field needs no removal.
    }
  }
}

export async function writeTextToClipboard(text: string, options: ClipboardCopyOptions = {}): Promise<boolean> {
  if ("clipboard" in options) {
    const clipboard = options.clipboard;
    if (typeof clipboard?.writeText === "function") {
      try {
        await clipboard.writeText(text);
        return true;
      } catch {
        // A refused permission still leaves the selection fallback below.
      }
    }
  } else {
    try {
      if (typeof navigator !== "undefined" && navigator.clipboard?.writeText !== undefined) {
        try {
          await navigator.clipboard.writeText(text);
          return true;
        } catch {
          // A refused permission still leaves the selection fallback below.
        }
      }
    } catch {
      // A missing clipboard API leaves the selection fallback below.
    }
  }
  let doc: Document | null;
  if ("document" in options) {
    doc = options.document ?? null;
  } else {
    try {
      doc = typeof document === "undefined" ? null : document;
    } catch {
      doc = null;
    }
  }
  return copyThroughSelection(text, doc);
}
