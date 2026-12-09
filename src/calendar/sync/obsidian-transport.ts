import { requestUrl } from "obsidian";
import type { HttpTransport } from "./dav";

/**
 * Obsidian-native HTTP transport using `requestUrl`.
 * Never uses Node `http`/`https`, ensuring CORS-free operation on macOS, Windows, iOS and Android.
 */
export const obsidianHttpTransport: HttpTransport = async (req) => {
  const response = await requestUrl({
    url: req.url,
    method: req.method,
    headers: req.headers,
    body: req.body,
    throw: false
  });
  const headers: Record<string, string> = {};
  for (const [k, v] of Object.entries(response.headers ?? {})) {
    headers[k.toLowerCase()] = v;
  }
  return {
    status: response.status,
    headers,
    text: response.text
  };
};
