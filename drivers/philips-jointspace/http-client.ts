/**
 * The few HTTP features the app needs from a TV, on Node's own http/https.
 * Replaces axios, which with its dependencies cost the app more memory than
 * everything else it loads. Behaves like axios did as the app used it.
 */
import * as http from "http";
import * as https from "https";

export interface HttpRequest {
  method: "GET" | "POST";
  url: string;
  headers?: Record<string, string>;
  /** Sent as JSON, unless it's already a string. */
  data?: unknown;
  /** Until the response headers arrive; after that, how long the body may stall. */
  timeoutMs: number;
  /** Used for https URLs, also after a redirect; http URLs use Node's global agent. */
  httpsAgent?: https.Agent;
  /** "buffer" returns the raw bytes; otherwise JSON is parsed when the body is JSON, whatever the content type. */
  responseType?: "json" | "buffer";
}

export interface HttpResponse {
  status: number;
  headers: http.IncomingHttpHeaders;
  data: unknown;
}

/**
 * A transport failure, with the Node error code (ECONNREFUSED, ECONNRESET, …),
 * ECONNABORTED for a timeout, or ERR_BAD_RESPONSE when a response stalls.
 */
export class HttpError extends Error {
  constructor(message: string, readonly code: string) {
    super(message);
    this.name = "HttpError";
  }
}

const MAX_REDIRECTS = 5;

export async function httpRequest(request: HttpRequest): Promise<HttpResponse> {
  let current = request;
  for (let redirects = 0; ; redirects++) {
    const response = await sendOnce(current);
    const location = response.headers.location;
    if (response.status < 300 || response.status >= 400 || response.status === 304 || !location) return response;
    if (redirects >= MAX_REDIRECTS) throw new HttpError("Too many redirects", "ERR_FR_TOO_MANY_REDIRECTS");
    const from = new URL(current.url);
    const to = new URL(location, from);
    // Like browsers: 301-303 continue as GET without the body, 307 and 308 repeat the request.
    const asGet = response.status <= 303 && current.method === "POST";
    current = {
      ...current,
      url: to.toString(),
      method: asGet ? "GET" : current.method,
      data: asGet ? undefined : current.data,
      // Credentials don't follow a redirect to another host or from HTTPS to HTTP.
      headers: to.host !== from.host || (from.protocol === "https:" && to.protocol === "http:")
        ? withoutHeader(current.headers, "authorization")
        : current.headers,
    };
  }
}

function withoutHeader(headers: Record<string, string> | undefined, name: string): Record<string, string> | undefined {
  if (!headers) return headers;
  return Object.fromEntries(Object.entries(headers).filter(([key]) => key.toLowerCase() !== name));
}

function sendOnce(request: HttpRequest): Promise<HttpResponse> {
  const url = new URL(request.url);
  const secure = url.protocol === "https:";
  const headers: Record<string, string | number> = { ...request.headers };
  let body: Buffer | undefined;
  if (request.data !== undefined) {
    body = Buffer.from(typeof request.data === "string" ? request.data : JSON.stringify(request.data));
    if (!Object.keys(headers).some((h) => h.toLowerCase() === "content-type")) {
      headers["Content-Type"] = "application/json";
    }
    headers["Content-Length"] = body.length;
  }

  return new Promise<HttpResponse>((resolve, reject) => {
    let settled = false;
    let timer: NodeJS.Timeout | undefined;
    const fail = (err: Error & { code?: string }) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err instanceof HttpError ? err : new HttpError(err.message, err.code ?? "ERR_UNKNOWN"));
    };

    const options = { method: request.method, headers, agent: secure ? request.httpsAgent : undefined };
    const req = (secure ? https : http).request(url, options, (res) => {
      // Headers are in: from now on only a stalled body times out, as with axios.
      clearTimeout(timer);
      res.setTimeout(request.timeoutMs, () => {
        fail(new HttpError("The TV stopped sending the response", "ERR_BAD_RESPONSE"));
        req.destroy();
      });
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer) => chunks.push(chunk));
      res.on("aborted", () => fail(new HttpError("Response aborted", "ECONNRESET")));
      res.on("error", fail);
      res.on("end", () => {
        if (settled) return;
        settled = true;
        const raw = Buffer.concat(chunks);
        resolve({
          status: res.statusCode ?? 0,
          headers: res.headers,
          data: request.responseType === "buffer" ? raw : parseBody(raw.toString("utf8")),
        });
      });
    });
    timer = setTimeout(() => {
      fail(new HttpError(`Timeout of ${request.timeoutMs}ms exceeded`, "ECONNABORTED"));
      req.destroy();
    }, request.timeoutMs);
    req.on("error", fail);
    req.end(body);
  });
}

function parseBody(text: string): unknown {
  // Like axios: strip a byte order mark, then parse JSON if it is JSON.
  const body = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  if (body === "") return body;
  try {
    return JSON.parse(body);
  } catch {
    return body;
  }
}
