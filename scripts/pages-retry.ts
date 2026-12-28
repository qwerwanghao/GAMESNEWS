import { setTimeout as delay } from "node:timers/promises";

const transientCodes = new Set([
  "EAI_AGAIN", "ECONNRESET", "ECONNREFUSED", "ETIMEDOUT", "EPIPE",
  "UND_ERR_SOCKET", "UND_ERR_CONNECT_TIMEOUT", "UND_ERR_HEADERS_TIMEOUT", "UND_ERR_BODY_TIMEOUT",
]);

class TemporaryResponse extends Error {}

/** Only for a detail page or a content-addressed object. Restart the whole operation, including HEAD. */
export async function retryPagesTransfer<T>(label: string, transfer: () => Promise<T>): Promise<T> {
  try {
    return await transfer();
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    const code = (error.cause as NodeJS.ErrnoException | undefined)?.code;
    if (!(error instanceof TemporaryResponse) && error.name !== "TimeoutError" && !transientCodes.has(code ?? "")) throw error;
    console.warn(`Pages retry once: ${label} (${code ?? error.message})`);
    await delay(750);
    return transfer();
  }
}

export async function fetchPagesTransfer(url: URL, init: RequestInit): Promise<Response> {
  const response = await fetch(url, init);
  if ([500, 502, 503, 504].includes(response.status)) {
    await response.body?.cancel();
    throw new TemporaryResponse(`${init.method ?? "GET"} ${url.pathname}: HTTP ${response.status}`);
  }
  return response;
}
