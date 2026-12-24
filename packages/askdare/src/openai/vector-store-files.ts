import type OpenAI from 'openai';
import type { VectorStoreFile } from '../gateway';

const text = (value: unknown): string | undefined =>
  typeof value === 'string' ? value : undefined;

/**
 * Every file of a vector store, with the attributes `askdare kb sync` writes (`GET
 * /vector_stores/{id}/files`, every page). For `kb sync` and the eval fingerprint, so it reads no
 * local files. When `signal` aborts, the SDK rejects instead of fetching another page, so a
 * listing cut short never answers part of a store.
 */
export async function listVectorStoreFiles(
  client: OpenAI,
  vectorStoreId: string,
  signal?: AbortSignal,
): Promise<VectorStoreFile[]> {
  const files: VectorStoreFile[] = [];
  const pages = client.vectorStores.files.list(
    vectorStoreId,
    { limit: 100 },
    signal ? { signal } : undefined,
  );
  for await (const file of pages) {
    files.push({
      fileId: file.id,
      status: file.status,
      path: text(file.attributes?.['path']),
      sha256: text(file.attributes?.['sha256']),
      title: text(file.attributes?.['title']),
      url: text(file.attributes?.['url']),
    });
  }
  return files;
}
