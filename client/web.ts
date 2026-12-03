import { Linking, Platform } from "react-native";

// This plugin typechecks without the DOM library. Declare only what this module uses.
interface DomFileLike {
  name: string;
  type: string;
  size: number;
}

interface DomFileListLike {
  length: number;
  [index: number]: DomFileLike;
}

interface DomFileReaderLike {
  result: string | null;
  onload: (() => void) | null;
  onerror: (() => void) | null;
  readAsDataURL(file: DomFileLike): void;
}

interface DomInputLike {
  type: string;
  accept: string;
  multiple: boolean;
  files: DomFileListLike | null;
  onchange: (() => void) | null;
  click(): void;
}

interface DomClipboardItemLike {
  kind: string;
  type: string;
  getAsFile(): DomFileLike | null;
}

interface DomPasteEventLike {
  clipboardData?: {
    items?: {
      length: number;
      [index: number]: DomClipboardItemLike;
    };
  };
  preventDefault(): void;
}

declare const window: {
  innerWidth?: number;
  open(url: string, target: string, features: string): unknown;
  addEventListener(type: string, listener: (event: DomPasteEventLike) => void): void;
  removeEventListener(type: string, listener: (event: DomPasteEventLike) => void): void;
};

declare const document: {
  createElement(tag: string): DomInputLike;
};

declare const FileReader: {
  new (): DomFileReaderLike;
};

export interface AttachedImageDraft {
  id: string;
  name: string;
  mimeType: string;
  data: string;
  dataUrl: string;
}

const MAX_IMAGE_BYTES = 10 * 1024 * 1024; // 10 MB per attached image

function readFileAsImageDraft(file: DomFileLike): Promise<AttachedImageDraft | null> {
  return new Promise((resolve) => {
    if (!file.type.startsWith("image/") || file.size > MAX_IMAGE_BYTES) {
      resolve(null);
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = typeof reader.result === "string" ? reader.result : "";
      const commaIdx = dataUrl.indexOf(",");
      if (!dataUrl.startsWith("data:image/") || commaIdx < 0) {
        resolve(null);
        return;
      }
      const data = dataUrl.slice(commaIdx + 1);
      resolve({
        id: `img-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        name: file.name || "pasted-image.png",
        mimeType: file.type || "image/png",
        data,
        dataUrl,
      });
    };
    reader.onerror = () => resolve(null);
    reader.readAsDataURL(file);
  });
}

export function isNarrowViewport(): boolean {
  if (Platform.OS !== "web") {
    return true;
  }
  if (typeof window !== "undefined" && typeof window.innerWidth === "number") {
    return window.innerWidth < 820;
  }
  return false;
}

export async function openExternal(url: string): Promise<void> {
  if (Platform.OS === "web") {
    window.open(url, "_blank", "noopener,noreferrer");
    return;
  }
  await Linking.openURL(url);
}

/** Opens the host file picker on web/desktop and returns selected images as base64 drafts. */
export function pickImagesFromDisk(maxCount = 6): Promise<AttachedImageDraft[]> {
  if (Platform.OS !== "web" || typeof document === "undefined" || typeof FileReader === "undefined") {
    return Promise.resolve([]);
  }
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = "image/*";
    input.multiple = true;
    let settled = false;
    input.onchange = () => {
      if (settled) return;
      settled = true;
      const files = input.files;
      if (!files || files.length === 0) {
        resolve([]);
        return;
      }
      const picked: DomFileLike[] = [];
      for (let i = 0; i < Math.min(files.length, maxCount); i += 1) {
        if (files[i]) picked.push(files[i]);
      }
      void Promise.all(picked.map((f) => readFileAsImageDraft(f))).then((results) =>
        resolve(results.filter((r): r is AttachedImageDraft => Boolean(r))),
      );
    };
    input.click();
  });
}

/**
 * Listens for clipboard image paste (Cmd+V / Ctrl+V) on web/desktop while an answer input is focused.
 * Only intercepts paste when the clipboard actually contains image items.
 */
export function subscribeImagePaste(
  active: boolean,
  onImages: (images: AttachedImageDraft[]) => void,
): () => void {
  if (
    !active ||
    Platform.OS !== "web" ||
    typeof window === "undefined" ||
    typeof FileReader === "undefined"
  ) {
    return () => {};
  }

  const handler = (event: DomPasteEventLike) => {
    const items = event.clipboardData?.items;
    if (!items || items.length === 0) return;

    const imageFiles: DomFileLike[] = [];
    for (let i = 0; i < items.length; i += 1) {
      const item = items[i];
      if (item && item.kind === "file" && item.type.startsWith("image/")) {
        const file = item.getAsFile();
        if (file) imageFiles.push(file);
      }
    }
    if (imageFiles.length === 0) return;

    event.preventDefault();
    void Promise.all(imageFiles.slice(0, 6).map((f) => readFileAsImageDraft(f))).then((results) => {
      const valid = results.filter((r): r is AttachedImageDraft => Boolean(r));
      if (valid.length > 0) {
        onImages(valid);
      }
    });
  };

  window.addEventListener("paste", handler);
  return () => {
    window.removeEventListener("paste", handler);
  };
}
