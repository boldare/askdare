import { describe, expect, it, vi } from 'vitest';
import { prepareUploads, UploadRefused } from './uploads';

const PDF_BYTES = Buffer.from('%PDF-1.4\n1 0 obj << >> endobj\n%%EOF\n');
const PDF = `data:application/pdf;base64,${PDF_BYTES.toString('base64')}`;
const ALLOWED = {
  images: true,
  pdf: true,
  maxBytes: PDF_BYTES.length,
  maxPerMessage: 2,
  maxPdfPages: 10,
};
const pdf = { url: PDF, name: 'offer.pdf', mediaType: 'application/pdf' } as const;

const refusal = async (promise: Promise<unknown>) => {
  const error = await promise.then(
    () => undefined,
    (reason: unknown) => reason,
  );
  expect(error).toBeInstanceOf(UploadRefused);
  const { key, params } = error as UploadRefused;
  return { key, params };
};

describe('prepareUploads', () => {
  it('reads files from data: and blob: URLs, up to the bot’s limits exactly', async () => {
    const url = URL.createObjectURL(new Blob([PDF_BYTES], { type: 'application/pdf' }));
    try {
      const files = await prepareUploads([pdf, { ...pdf, url, kind: 'pdf' }], ALLOWED);
      expect(files.map((file) => [file.name, file.kind, file.blob.size])).toEqual([
        ['offer.pdf', 'pdf', PDF_BYTES.length],
        ['offer.pdf', 'pdf', PDF_BYTES.length],
      ]);
    } finally {
      URL.revokeObjectURL(url);
    }
    expect(await prepareUploads([], undefined)).toEqual([]);
  });

  it('refuses a bot without attachments, too many files, a file too large and a kind the bot or the UI doesn’t allow', async () => {
    expect(await refusal(prepareUploads([pdf], undefined))).toEqual({
      key: 'attachment.unsupported',
      params: undefined,
    });
    expect(await refusal(prepareUploads([pdf, pdf, pdf], ALLOWED))).toEqual({
      key: 'attachment.tooMany',
      params: { count: 2 },
    });
    const large = `data:application/pdf;base64,${Buffer.alloc(150_001, 0x20).toString('base64')}`;
    expect(
      await refusal(prepareUploads([{ ...pdf, url: large }], { ...ALLOWED, maxBytes: 150_000 })),
    ).toEqual({ key: 'attachment.tooLarge', params: { size: '0.1 MB' } });
    expect(await refusal(prepareUploads([pdf], { ...ALLOWED, pdf: false }))).toMatchObject({
      key: 'attachment.unsupported',
    });
    // An image part holding a PDF isn't an image.
    expect(await refusal(prepareUploads([{ ...pdf, kind: 'image' }], ALLOWED))).toMatchObject({
      key: 'attachment.unsupported',
    });
  });

  it('decodes a data: URL without fetching it, which a strict connect-src would block', async () => {
    const download = vi.spyOn(globalThis, 'fetch');
    try {
      const [file] = await prepareUploads([pdf], ALLOWED);
      expect(file?.blob.size).toBe(PDF_BYTES.length);
      expect(download).not.toHaveBeenCalled();
    } finally {
      download.mockRestore();
    }
  });

  it('never fetches a URL the page doesn’t hold itself', async () => {
    const download = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(
        new Response('%PDF-1.4', { headers: { 'content-type': 'application/pdf' } }),
      );
    try {
      expect(
        await refusal(
          prepareUploads([{ ...pdf, url: 'https://files.example.com/data:offer.pdf' }], ALLOWED),
        ),
      ).toMatchObject({ key: 'attachment.unsupported' });
      expect(download).not.toHaveBeenCalled();
    } finally {
      download.mockRestore();
    }
  });
});
