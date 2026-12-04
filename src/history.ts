export type HistoryEntry = {
  id: string;
  timestamp: number;
  prompt: string;
  answer: string;
  thumbnail: string;
  screenshot?: string;
  url?: string;
  title?: string;
};

const key = 'interactionHistory';
const limit = 50;
// chrome.storage.local.QUOTA_BYTES is 10 MiB. Leave room for the API key and model.
const defaultQuotaBytes = 10 * 1024 * 1024;
let writes: Promise<void> = Promise.resolve();

class HistoryQuotaError extends Error {
  constructor() {
    super('QUOTA_BYTES quota exceeded');
    this.name = 'HistoryQuotaError';
  }
}

function isHistoryEntry(value: unknown): value is HistoryEntry {
  if (typeof value !== 'object' || value === null) return false;
  const entry = value as Partial<HistoryEntry>;
  return typeof entry.id === 'string' && entry.id.length > 0 &&
    typeof entry.timestamp === 'number' && Number.isFinite(new Date(entry.timestamp).getTime()) &&
    typeof entry.prompt === 'string' && typeof entry.answer === 'string' &&
    typeof entry.thumbnail === 'string';
}

export async function readHistory(): Promise<HistoryEntry[]> {
  const stored = await chrome.storage.local.get<{ [key]: unknown }>({ [key]: [] });
  const entries = stored[key];
  return Array.isArray(entries) ? entries.filter(isHistoryEntry) : [];
}

export async function revisitInteraction(id: string): Promise<HistoryEntry | undefined> {
  if (!id) return;
  return (await readHistory()).find((entry) => entry.id === id);
}

export function revisitPageUrl(entry: Pick<HistoryEntry, 'url'>): string | undefined {
  return entry.url && /^https?:\/\//i.test(entry.url) ? entry.url : undefined;
}

// Keep saves and deletes from overwriting each other in the extension worker.
type HistoryUpdate = HistoryEntry[] | undefined;

function updateHistory(
  update: (entries: HistoryEntry[]) => HistoryUpdate | Promise<HistoryUpdate>,
  shrinkOnQuota = false,
) {
  const write = writes.then(async () => {
    const entries = await readHistory();
    const updated = await update(entries);
    if (!updated) return;
    await storeEntries(updated, shrinkOnQuota);
  });
  writes = write.catch(() => {});
  return write;
}

export async function saveInteraction(
  prompt: string, answer: string, image: string, signal: AbortSignal, source: { url?: string; title?: string },
) {
  if (signal.aborted) return;
  // Queue the save before compression so a later clear also removes this capture.
  await updateHistory(async (entries) => {
    if (signal.aborted) return;
    const { screenshot, thumbnail } = await compressImages(image);
    if (signal.aborted) return;
    return [{
      id: crypto.randomUUID(),
      timestamp: Date.now(),
      prompt,
      answer,
      thumbnail,
      screenshot,
      url: source.url?.slice(0, 4096),
      title: source.title?.slice(0, 500),
    }, ...entries].slice(0, limit);
  }, true);
}

export function deleteInteraction(id: string) {
  return updateHistory((entries) => entries.filter((entry) => entry.id !== id));
}

export function clearHistory() {
  return updateHistory(() => []);
}

function payloadBytes(entries: HistoryEntry[]): number {
  // Match chrome.storage.local, which counts the key plus the UTF-8 JSON of the value.
  return key.length + new Blob([JSON.stringify(entries)]).size;
}

function withoutScreenshot(entry: HistoryEntry): HistoryEntry {
  if (!entry.screenshot) return entry;
  const copy = { ...entry };
  delete copy.screenshot;
  return copy;
}

// Keep the newest entries that fit. Stop before an older entry that would overflow.
function pack(entries: HistoryEntry[], budget: number): HistoryEntry[] | undefined {
  const kept: HistoryEntry[] = [];
  for (const entry of entries) {
    if (payloadBytes([...kept, entry]) > budget) {
      if (!kept.length) return undefined;
      break;
    }
    kept.push(entry);
  }
  return kept;
}

function fitToBudget(entries: HistoryEntry[], budget: number): HistoryEntry[] {
  const limited = entries.slice(0, limit);
  const packed = pack(limited, budget) ?? pack(limited.map((entry, index) => (
    index === 0 ? withoutScreenshot(entry) : entry
  )), budget);
  if (!packed) throw new HistoryQuotaError();
  return packed;
}

function shrinkForQuota(entries: HistoryEntry[]): HistoryEntry[] | undefined {
  if (entries.length > 1) return entries.slice(0, -1);
  const [newest] = entries;
  if (newest?.screenshot) return [withoutScreenshot(newest)];
  return undefined;
}

function isQuotaError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error ?? '');
  return /quota/i.test(message);
}

function quotaBytes(): number {
  const declared = chrome.storage.local.QUOTA_BYTES;
  return typeof declared === 'number' && Number.isFinite(declared) && declared > 0
    ? declared
    : defaultQuotaBytes;
}

async function historyBudget(): Promise<number> {
  const quota = quotaBytes();
  const reserve = Math.min(64 * 1024, Math.floor(quota / 10));
  if (typeof chrome.storage.local.getBytesInUse !== 'function') return Math.max(0, quota - reserve);
  try {
    const [total, history] = await Promise.all([
      chrome.storage.local.getBytesInUse(null),
      chrome.storage.local.getBytesInUse(key),
    ]);
    const others = Math.max(0, total - history);
    return Math.max(0, quota - reserve - others);
  } catch {
    return Math.max(0, quota - reserve);
  }
}

async function storeEntries(entries: HistoryEntry[], shrinkOnQuota: boolean) {
  let candidate = shrinkOnQuota ? fitToBudget(entries, await historyBudget()) : entries;
  for (;;) {
    try {
      await chrome.storage.local.set({ [key]: candidate });
      return;
    } catch (error) {
      if (!shrinkOnQuota || !isQuotaError(error)) throw error;
      const smaller = shrinkForQuota(candidate);
      // A failed write leaves the previous history in place.
      if (!smaller || payloadBytes(smaller) >= payloadBytes(candidate)) throw new HistoryQuotaError();
      candidate = smaller;
    }
  }
}

async function compressImages(image: string) {
  const png = atob(image.slice(image.indexOf(',') + 1));
  const bytes = Uint8Array.from(png, (byte) => byte.charCodeAt(0));
  const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
  try {
    const thumbnail = await encodeJpeg(bitmap, 320, 200, 0.7);
    const budget = 150_000 - thumbnail.length;
    const large = await encodeJpeg(bitmap, 1200, 1200, 0.6);
    // Bound bytes per entry so even image-heavy history fits within local storage.
    const screenshot = large.length <= budget ? large : await encodeJpeg(bitmap, 500, 500, 0.5);
    return { thumbnail, screenshot: screenshot.length <= budget ? screenshot : thumbnail };
  } finally {
    bitmap.close();
  }
}

async function encodeJpeg(bitmap: ImageBitmap, width: number, height: number, quality: number) {
  const scale = Math.min(1, width / bitmap.width, height / bitmap.height);
  const canvas = new OffscreenCanvas(
    Math.max(1, Math.round(bitmap.width * scale)),
    Math.max(1, Math.round(bitmap.height * scale)),
  );
  const context = canvas.getContext('2d');
  if (!context) throw new Error('Screenshot unavailable');
  context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  const jpeg = await canvas.convertToBlob({ type: 'image/jpeg', quality });
  const encoded = Array.from(new Uint8Array(await jpeg.arrayBuffer()), (byte) => String.fromCharCode(byte)).join('');
  return `data:image/jpeg;base64,${btoa(encoded)}`;
}
