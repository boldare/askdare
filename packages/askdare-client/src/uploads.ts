import type { ChatAttachments } from '../../askdare/src/chat/config';
import { type PreparedFile, prepareFile } from '../../askdare/src/chat/prepare-file';

/** A file the visitor attached, as the page holds it. */
export interface UploadSource {
  /** A `data:` or `blob:` URL. Any other URL is refused and never fetched. */
  readonly url: string;
  readonly name: string;
  /** Empty when unknown: the URL's own type counts then. */
  readonly mediaType: string;
  /** What the file must be, when the UI says so. Without it, the file's type decides. */
  readonly kind?: 'image' | 'pdf';
}

/** A file the bot doesn't take, with the text key and params that say why. */
export class UploadRefused extends Error {
  readonly key: string;
  readonly params: Readonly<Record<string, string | number>> | undefined;

  constructor(key: string, params?: Readonly<Record<string, string | number>>) {
    super(key);
    this.name = 'UploadRefused';
    this.key = key;
    this.params = params;
  }
}

const megabytes = (bytes: number): string => `${Math.floor(bytes / 100_000) / 10} MB`;

/**
 * A file's content, only from what the page holds itself. A `data:` URL is decoded here, since
 * fetching one needs `data:` in the page's `connect-src`.
 */
async function readFile(url: string): Promise<Blob> {
  if (url.startsWith('blob:')) return (await fetch(url)).blob();
  const [, type = '', base64, content] = /^data:([^,;]*)[^,]*?(;base64)?,(.*)$/s.exec(url) ?? [];
  if (content === undefined) throw new TypeError('Not a data: or blob: URL');
  const decoded = decodeURIComponent(content);
  const bytes = base64 ? Uint8Array.from(atob(decoded), (c) => c.charCodeAt(0)) : decoded;
  return new Blob([bytes], { type });
}

/**
 * Reads and checks a message's files against the bot's attachment settings, before any upload:
 * the kinds, `maxPerMessage` and `maxBytes`, as askdare's own chat checks them. Rejects with
 * `UploadRefused`.
 */
export async function prepareUploads(
  files: readonly UploadSource[],
  allowed: ChatAttachments | undefined,
): Promise<PreparedFile[]> {
  if (files.length === 0) return [];
  if (!allowed) throw new UploadRefused('attachment.unsupported');
  if (files.length > allowed.maxPerMessage) {
    throw new UploadRefused('attachment.tooMany', { count: allowed.maxPerMessage });
  }
  const prepared: PreparedFile[] = [];
  for (const file of files) {
    let result: PreparedFile;
    try {
      const blob = await readFile(file.url);
      const kinds = {
        images: allowed.images && file.kind !== 'pdf',
        pdf: allowed.pdf && file.kind !== 'image',
      };
      const type = file.mediaType || blob.type;
      result = await prepareFile(new File([blob], file.name, { type }), kinds);
    } catch {
      throw new UploadRefused('attachment.unsupported');
    }
    if (result.blob.size > allowed.maxBytes) {
      throw new UploadRefused('attachment.tooLarge', { size: megabytes(allowed.maxBytes) });
    }
    prepared.push(result);
  }
  return prepared;
}
