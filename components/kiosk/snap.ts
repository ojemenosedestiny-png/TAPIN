"use client";

/**
 * Photo at every tap, on the kiosk. The front camera stays ready in the background; at a tap one frame is
 * grabbed at once (no button, no delay to the tap) and encoded off the critical path as a small JPEG.
 * Photos of taps made offline wait in the browser's Cache Storage and go up after their tap syncs.
 * A camera problem never blocks a tap: every function here fails quietly.
 */

const CACHE = "tapin-kiosk-snaps-v1";
const key = (clientId: string) => `/kiosk/snap/${clientId}`;
const WIDTH = 480;
/** The server refuses bigger photos (MAX_PHOTO_CHARS); stay well under it. */
const MAX_CHARS = 280_000;
/** Offline photos kept at most; the oldest go first. */
const MAX_SAVED = 300;

export type SnapCamera = {
  start: () => Promise<boolean>;
  stop: () => void;
  /** Grabs the current frame now; resolves to a JPEG data URL, or null if the camera isn't ready. */
  snap: () => Promise<string | null> | null;
  ready: () => boolean;
  /** The live stream, for the camera check screen. */
  stream: () => MediaStream | null;
};

export function createSnapCamera(): SnapCamera {
  let stream: MediaStream | null = null;
  let video: HTMLVideoElement | null = null;
  let starting: Promise<boolean> | null = null;

  const stop = () => {
    stream?.getTracks().forEach((t) => t.stop());
    stream = null;
    if (video) video.srcObject = null;
    starting = null;
  };

  const start = () => (starting ??= (async () => {
    try {
      if (!navigator.mediaDevices?.getUserMedia) return false;
      stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "user", width: { ideal: 640 }, height: { ideal: 480 } }, audio: false });
      video ??= Object.assign(document.createElement("video"), { muted: true, playsInline: true });
      video.srcObject = stream;
      await video.play().catch(() => {});
      return true;
    } catch {
      stop();
      return false;
    }
  })());

  const ready = () => !!video && !!stream && video.readyState >= 2 && video.videoWidth > 0;

  const snap = () => {
    if (!ready()) return null;
    const v = video!;
    const c = document.createElement("canvas");
    c.width = WIDTH;
    c.height = Math.round((WIDTH * v.videoHeight) / v.videoWidth);
    const ctx = c.getContext("2d");
    if (!ctx) return null;
    ctx.drawImage(v, 0, 0, c.width, c.height); // the moment of the tap, frozen now
    return encode(c, 0.72).then((url) => (url && url.length > MAX_CHARS ? encode(c, 0.5) : url)).then((url) => (url && url.length <= MAX_CHARS ? url : null));
  };

  return { start, stop, snap, ready, stream: () => stream };
}

function encode(canvas: HTMLCanvasElement, quality: number): Promise<string | null> {
  return new Promise((resolve) => {
    canvas.toBlob((blob) => {
      if (!blob) return resolve(null);
      const r = new FileReader();
      r.onload = () => resolve(typeof r.result === "string" ? r.result : null);
      r.onerror = () => resolve(null);
      r.readAsDataURL(blob);
    }, "image/jpeg", quality);
  });
}

async function cache(): Promise<Cache | null> {
  try {
    return typeof caches === "undefined" ? null : await caches.open(CACHE);
  } catch {
    return null;
  }
}

/** Keeps an offline tap's photo until its tap has been sent. */
export async function saveSnap(clientId: string, dataUrl: string): Promise<void> {
  const c = await cache();
  if (!c) return;
  try {
    await c.put(key(clientId), new Response(dataUrl, { headers: { "Content-Type": "text/plain", "X-Saved": String(Date.now()) } }));
    const keys = await c.keys();
    if (keys.length > MAX_SAVED) await Promise.all(keys.slice(0, keys.length - MAX_SAVED).map((k) => c.delete(k)));
  } catch {
    // storage full: the alert goes without the photo
  }
}

/** The saved photo for a tap (and forgets it). */
export async function takeSnap(clientId: string): Promise<string | null> {
  const c = await cache();
  if (!c) return null;
  try {
    const res = await c.match(key(clientId));
    if (!res) return null;
    const text = await res.text();
    await c.delete(key(clientId));
    return text;
  } catch {
    return null;
  }
}

/** Sends a tap's photo ("" = none, so the parent's alert goes straight away without one). */
export async function sendSnap(post: (body: string) => Promise<Response>, clientId: string, photo: string): Promise<void> {
  try {
    await post(JSON.stringify({ client_id: clientId, photo }));
  } catch {
    // offline again: the alert still goes (without the photo) after a short wait
  }
}
