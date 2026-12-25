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

interface DomWheelEventLike {
  deltaX: number;
  deltaY: number;
  deltaMode?: number;
  ctrlKey: boolean;
  metaKey: boolean;
  clientX: number;
  clientY: number;
  preventDefault(): void;
}

interface DomKeyboardEventLike {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  preventDefault(): void;
}

interface DomPointerEventLike {
  button: number;
  clientX: number;
  clientY: number;
  preventDefault(): void;
}

interface DomEventListenerOptionsLike {
  passive?: boolean;
}

declare const window: {
  innerWidth?: number;
  innerHeight?: number;
  open(url: string, target: string, features: string): unknown;
  addEventListener(
    type: string,
    listener: (event: never) => void,
    options?: DomEventListenerOptionsLike | boolean,
  ): void;
  removeEventListener(
    type: string,
    listener: (event: never) => void,
    options?: DomEventListenerOptionsLike | boolean,
  ): void;
};

interface DomAnchorLike {
  href: string;
  download: string;
  rel?: string;
  style?: { display?: string };
  click(): void;
  remove?(): void;
}

interface DomDocumentLike {
  createElement(tag: "input"): DomInputLike;
  createElement(tag: "a"): DomAnchorLike;
  body?: {
    appendChild(node: unknown): void;
    removeChild(node: unknown): void;
  };
}

declare const document: DomDocumentLike;

declare const atob: (data: string) => string;

declare const Blob: {
  new (parts: Array<Uint8Array | string>, options?: { type?: string }): unknown;
};

declare const URL: {
  createObjectURL(blob: unknown): string;
  revokeObjectURL(url: string): void;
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

  window.addEventListener("paste", handler as (event: never) => void);
  return () => {
    window.removeEventListener("paste", handler as (event: never) => void);
  };
}

export interface LightboxGestureBounds {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

export interface LightboxGestureCallbacks {
  getBounds(): LightboxGestureBounds | null;
  onPinchZoom(factor: number, clientX: number, clientY: number): void;
  onPan(deltaX: number, deltaY: number): void;
  onDoubleClick(clientX: number, clientY: number): void;
  onEscape(): void;
  onPrev(): void;
  onNext(): void;
  onResetZoom(): void;
  onStepZoom(direction: 1 | -1): void;
}

/**
 * Captures trackpad pinch-to-zoom (wheel + ctrlKey), two-finger pan (wheel),
 * click-and-drag pan, double-click zoom, and Esc/Arrow keyboard shortcuts
 * while the full-screen proof lightbox is open on desktop/web. No-op on native.
 */
export function subscribeLightboxGestures(
  active: boolean,
  callbacks: LightboxGestureCallbacks,
): () => void {
  if (!active || Platform.OS !== "web" || typeof window === "undefined") {
    return () => {};
  }

  const isInsideCanvas = (clientX: number, clientY: number): boolean => {
    const b = callbacks.getBounds();
    if (!b) return true;
    return clientX >= b.left && clientX <= b.right && clientY >= b.top && clientY <= b.bottom;
  };

  let dragging = false;
  let lastX = 0;
  let lastY = 0;

  const onWheel = (event: DomWheelEventLike) => {
    // Always prevent default while full-screen lightbox is open so the host app
    // never zooms chrome or scrolls behind the overlay.
    event.preventDefault();

    const modeScale = event.deltaMode === 1 ? 18 : event.deltaMode === 2 ? 320 : 1;
    const dx = event.deltaX * modeScale;
    const dy = event.deltaY * modeScale;

    if (event.ctrlKey || event.metaKey) {
      // macOS Electron/Chromium fires wheel with ctrlKey=true for trackpad pinch gestures.
      const clampedDy = Math.max(-80, Math.min(80, dy));
      const factor = Math.exp(-clampedDy * 0.012);
      callbacks.onPinchZoom(factor, event.clientX, event.clientY);
    } else {
      callbacks.onPan(-dx, -dy);
    }
  };

  const onPointerDown = (event: DomPointerEventLike) => {
    if (event.button !== 0) return;
    if (!isInsideCanvas(event.clientX, event.clientY)) return;
    dragging = true;
    lastX = event.clientX;
    lastY = event.clientY;
  };

  const onPointerMove = (event: DomPointerEventLike) => {
    if (!dragging) return;
    const dx = event.clientX - lastX;
    const dy = event.clientY - lastY;
    lastX = event.clientX;
    lastY = event.clientY;
    if (dx !== 0 || dy !== 0) {
      callbacks.onPan(dx, dy);
    }
  };

  const onPointerUp = () => {
    dragging = false;
  };

  const onDoubleClick = (event: DomPointerEventLike) => {
    if (!isInsideCanvas(event.clientX, event.clientY)) return;
    event.preventDefault();
    callbacks.onDoubleClick(event.clientX, event.clientY);
  };

  const onKeyDown = (event: DomKeyboardEventLike) => {
    if (event.key === "Escape") {
      event.preventDefault();
      callbacks.onEscape();
    } else if (event.key === "ArrowLeft") {
      event.preventDefault();
      callbacks.onPrev();
    } else if (event.key === "ArrowRight") {
      event.preventDefault();
      callbacks.onNext();
    } else if (event.key === "0") {
      event.preventDefault();
      callbacks.onResetZoom();
    } else if (event.key === "+" || event.key === "=") {
      event.preventDefault();
      callbacks.onStepZoom(1);
    } else if (event.key === "-") {
      event.preventDefault();
      callbacks.onStepZoom(-1);
    }
  };

  const preventGesture = (event: { preventDefault(): void }) => {
    event.preventDefault();
  };

  window.addEventListener("wheel", onWheel as (event: never) => void, { passive: false });
  window.addEventListener("pointerdown", onPointerDown as (event: never) => void);
  window.addEventListener("pointermove", onPointerMove as (event: never) => void);
  window.addEventListener("pointerup", onPointerUp as (event: never) => void);
  window.addEventListener("pointercancel", onPointerUp as (event: never) => void);
  window.addEventListener("dblclick", onDoubleClick as (event: never) => void);
  window.addEventListener("keydown", onKeyDown as (event: never) => void);
  window.addEventListener("gesturestart", preventGesture as (event: never) => void);
  window.addEventListener("gesturechange", preventGesture as (event: never) => void);

  return () => {
    window.removeEventListener("wheel", onWheel as (event: never) => void, { passive: false });
    window.removeEventListener("pointerdown", onPointerDown as (event: never) => void);
    window.removeEventListener("pointermove", onPointerMove as (event: never) => void);
    window.removeEventListener("pointerup", onPointerUp as (event: never) => void);
    window.removeEventListener("pointercancel", onPointerUp as (event: never) => void);
    window.removeEventListener("dblclick", onDoubleClick as (event: never) => void);
    window.removeEventListener("keydown", onKeyDown as (event: never) => void);
    window.removeEventListener("gesturestart", preventGesture as (event: never) => void);
    window.removeEventListener("gesturechange", preventGesture as (event: never) => void);
  };
}

function base64ToBlobUrl(base64: string, mimeType: string): string | null {
  if (
    Platform.OS !== "web" ||
    typeof atob !== "function" ||
    typeof Blob === "undefined" ||
    typeof URL === "undefined"
  ) {
    return null;
  }
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  const blob = new Blob([bytes], { type: mimeType });
  return URL.createObjectURL(blob);
}

/** Triggers a native browser/app file download from a base64 payload on web/desktop. */
export function downloadBase64File(base64: string, fileName: string, mimeType: string): boolean {
  if (Platform.OS !== "web" || typeof document === "undefined") {
    return false;
  }
  const url = base64ToBlobUrl(base64, mimeType);
  if (!url) return false;
  try {
    const link = document.createElement("a");
    link.href = url;
    link.download = fileName;
    if (link.style) link.style.display = "none";
    document.body?.appendChild(link);
    link.click();
    if (typeof link.remove === "function") {
      link.remove();
    } else {
      document.body?.removeChild(link);
    }
    setTimeout(() => {
      try {
        URL.revokeObjectURL(url);
      } catch {
        // Ignore revoke errors
      }
    }, 30_000);
    return true;
  } catch {
    return false;
  }
}

/** Opens a base64 PDF or document in a new browser tab/window on web/desktop. */
export function openBase64InNewTab(base64: string, mimeType: string): boolean {
  if (Platform.OS !== "web" || typeof window === "undefined") {
    return false;
  }
  const url = base64ToBlobUrl(base64, mimeType);
  if (!url) return false;
  try {
    window.open(url, "_blank", "noopener,noreferrer");
    setTimeout(() => {
      try {
        URL.revokeObjectURL(url);
      } catch {
        // Ignore revoke errors
      }
    }, 120_000);
    return true;
  } catch {
    return false;
  }
}
