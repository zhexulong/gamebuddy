import type { IncomingMessage, ServerResponse } from "node:http";
import { admitBrokerMutation, type BrokerMutationAdmission } from "./session-broker-auth.js";

export const SHELL_ACTIONS = ["quit", "check-update", "open-diagnostics"] as const;
export type ShellAction = (typeof SHELL_ACTIONS)[number];

export const SHELL_CONTROL_ROUTE_PREFIX = "/api/shell/v1/";
const MAX_SHELL_CONTROL_BODY_BYTES = 512;
const ATTACHED_EXTERNAL_HOST_MESSAGE =
  "External Host is running; close or update it from the terminal that started it.";

export interface ShellControlPort {
  readonly owner: "spawned" | "attached";
  dispatch(
    action: ShellAction,
    context: Readonly<{ idempotencyKey?: string }>,
  ): Promise<Readonly<{ status: "accepted" | "completed"; message?: string }>>;
}

export interface ShellControlHandlerOptions<TSession = Readonly<{ csrf: string }>> {
  readonly origin: string;
  readonly port: ShellControlPort;
  readonly authenticate: (request: IncomingMessage, origin: string) => TSession | null;
  readonly csrfOf: (session: TSession) => string;
}

export function matchShellControlAction(pathname: string): ShellAction | undefined {
  return SHELL_ACTIONS.find((action) => pathname === `${SHELL_CONTROL_ROUTE_PREFIX}${action}`);
}

function isJsonContentType(value: string | undefined): boolean {
  return value !== undefined && /^application\/json(?:\s*;|$)/iu.test(value);
}

function sendShellJson(
  response: ServerResponse,
  statusCode: number,
  body: unknown,
  headers: Readonly<Record<string, string>> = {},
): void {
  const payload = Buffer.from(JSON.stringify(body), "utf8");
  response.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "Content-Length": String(payload.length),
    ...headers,
  });
  response.end(payload);
}

function readBoundedBody(request: IncomingMessage): Promise<Buffer | undefined> {
  const contentLength = request.headers["content-length"];
  if (contentLength !== undefined) {
    if (!/^\d+$/u.test(contentLength) || Number(contentLength) > MAX_SHELL_CONTROL_BODY_BYTES) {
      request.resume();
      return Promise.resolve(undefined);
    }
  }

  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;

    const cleanup = () => {
      request.off("data", onData);
      request.off("end", onEnd);
      request.off("error", onError);
      request.off("aborted", onAborted);
    };
    const settle = (value: Buffer | undefined) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (value === undefined) request.resume();
      resolve(value);
    };
    const onData = (chunk: Buffer | string) => {
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += bytes.length;
      if (total > MAX_SHELL_CONTROL_BODY_BYTES) {
        settle(undefined);
        return;
      }
      chunks.push(bytes);
    };
    const onEnd = () => settle(Buffer.concat(chunks, total));
    const onError = () => settle(undefined);
    const onAborted = () => settle(undefined);

    request.on("data", onData);
    request.once("end", onEnd);
    request.once("error", onError);
    request.once("aborted", onAborted);
  });
}

function isParameterlessJsonBody(body: Buffer, contentType: string | undefined): boolean {
  if (body.length === 0) return true;
  if (!isJsonContentType(contentType)) return false;
  let parsed: unknown;
  try {
    parsed = JSON.parse(body.toString("utf8"));
  } catch {
    return false;
  }
  return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) && Object.keys(parsed).length === 0;
}

function admitShellControlMutation<TSession>(
  request: IncomingMessage,
  options: ShellControlHandlerOptions<TSession>,
): BrokerMutationAdmission<TSession> {
  let expectedHost: string;
  let url: URL;
  try {
    expectedHost = new URL(options.origin).host;
    url = new URL(request.url ?? "/", options.origin);
  } catch {
    return { ok: false, status: 401, code: "unauthorized" };
  }
  if (request.headers.host !== expectedHost) {
    return { ok: false, status: 401, code: "unauthorized" };
  }
  return admitBrokerMutation(request, url, options.origin, options.authenticate, options.csrfOf);
}

export async function handleShellControlRequest<TSession>(
  request: IncomingMessage,
  response: ServerResponse,
  options: ShellControlHandlerOptions<TSession>,
): Promise<boolean> {
  const target = request.url ?? "/";
  const queryIndex = target.indexOf("?");
  const pathname = queryIndex === -1 ? target : target.slice(0, queryIndex);
  if (!pathname.startsWith(SHELL_CONTROL_ROUTE_PREFIX)) return false;

  const action = matchShellControlAction(pathname);
  if (action === undefined) {
    sendShellJson(response, 404, { ok: false, code: "shell_action_not_found" });
    return true;
  }
  if (queryIndex !== -1) {
    sendShellJson(response, 400, { ok: false, code: "shell_action_unexpected_parameters" });
    return true;
  }
  if (request.method !== "POST") {
    sendShellJson(response, 405, { ok: false, code: "method_not_allowed" }, { Allow: "POST" });
    return true;
  }

  const admitted = admitShellControlMutation(request, options);
  if (!admitted.ok) {
    sendShellJson(response, admitted.status, { ok: false, code: admitted.code });
    return true;
  }

  const body = await readBoundedBody(request);
  if (body === undefined || !isParameterlessJsonBody(body, request.headers["content-type"])) {
    sendShellJson(response, 400, { ok: false, code: "shell_action_unexpected_parameters" });
    return true;
  }

  if (options.port.owner === "attached" && action !== "open-diagnostics") {
    sendShellJson(response, 409, {
      ok: false,
      code: "attached_external_host_active",
      status: "attached_external_host_active",
      message: ATTACHED_EXTERNAL_HOST_MESSAGE,
    });
    return true;
  }

  const rawIdempotencyKey = request.headers["idempotency-key"];
  const idempotencyKey = typeof rawIdempotencyKey === "string" ? rawIdempotencyKey : undefined;
  try {
    const result = await options.port.dispatch(action, idempotencyKey === undefined ? {} : { idempotencyKey });
    if (result.status !== "accepted" && result.status !== "completed") {
      sendShellJson(response, 503, { ok: false, code: "shell_control_unavailable" });
      return true;
    }
    sendShellJson(response, result.status === "accepted" ? 202 : 200, {
      ok: true,
      action,
      status: result.status,
      ...(result.message ? { message: result.message } : {}),
    });
  } catch {
    sendShellJson(response, 503, { ok: false, code: "shell_control_unavailable" });
  }
  return true;
}
