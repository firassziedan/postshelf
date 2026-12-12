import type { ImportPreview } from '../../../shared/types.ts';
import { ApiError, CSRF_HEADER, CSRF_VALUE, apiErrorFrom } from './client.ts';

export type UploadProgress = { sent: number; total: number };

const abortError = () => new DOMException('The upload was cancelled', 'AbortError');

/**
 * Uploads export files and resolves with the preview of what importing them would do. This is the one
 * request that goes out as an XMLHttpRequest, because `fetch` cannot report how much of a request body has
 * been sent, and an export can be hundreds of megabytes. It follows the `api` client otherwise: the CSRF
 * header, no content-type of its own (the browser adds the multipart boundary), failures as {@link ApiError}.
 * Aborting `signal` stops the upload and rejects with an `AbortError`, which is not an ApiError.
 */
export function uploadImportFiles(
  files: File[],
  options: { onProgress?: (progress: UploadProgress) => void; signal?: AbortSignal } = {},
): Promise<ImportPreview> {
  const { onProgress, signal } = options;
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortError());
      return;
    }
    const form = new FormData();
    for (const file of files) form.append('files', file, file.name);

    const xhr = new XMLHttpRequest();
    const cancel = () => xhr.abort();
    const finish = () => signal?.removeEventListener('abort', cancel);

    xhr.open('POST', '/api/imports');
    xhr.setRequestHeader(CSRF_HEADER, CSRF_VALUE);
    xhr.responseType = 'text';
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress?.({ sent: e.loaded, total: e.total });
    };
    xhr.onload = () => {
      finish();
      let body: unknown = null;
      try {
        body = JSON.parse(xhr.responseText);
      } catch {
        // Not JSON: an HTML error page from a proxy, say. The status alone then tells what happened.
      }
      if (xhr.status >= 200 && xhr.status < 300) {
        if (body === null) reject(new ApiError(xhr.status, 'HTTP_ERROR', 'The server sent an answer the page could not read.'));
        else resolve(body as ImportPreview);
      } else {
        reject(apiErrorFrom(xhr.status, xhr.statusText, body));
      }
    };
    xhr.onerror = () => {
      finish();
      reject(new ApiError(0, 'NETWORK', 'Cannot reach the dashboard server. Is it running?'));
    };
    xhr.onabort = () => {
      finish();
      reject(abortError());
    };
    signal?.addEventListener('abort', cancel, { once: true });
    xhr.send(form);
  });
}
