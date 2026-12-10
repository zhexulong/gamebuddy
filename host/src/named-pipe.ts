import { EventEmitter } from "node:events";
import { createConnection, type Socket } from "node:net";

import { MAX_MESSAGE_BYTES } from "./bridge-protocol/frame.js";

export type NamedPipeFrameStage =
  | "pipe_bytes_received"
  | "pipe_frame_header_accepted"
  | "pipe_frame_payload_complete"
  | "pipe_frame_dispatched"
  | "pipe_write_completed"
  | "pipe_write_failed";

/**
 * Turn one outbound frame into its JSON text, or refuse it.
 *
 * INJECTED, not imported. A frame's encoding carries the protocol's own refusals - a frame above the size bound, and the
 * payload contracts a particular message type owes - and those belong to the protocol that declares the messages, not to
 * the transport that writes bytes. The one caller supplies it (`local-stardew-bridge.ts` passes `serializeBounded`), so the
 * transport never reaches into a game's schema and the wire keeps one serializer.
 */
export type NamedPipeFrameEncoder = (value: unknown) => string;

/** Windows local named-pipe framing shared with LocalPipeBridge.cs. */
export class NamedPipeTransport {
  readonly #events = new EventEmitter();
  readonly #encode: NamedPipeFrameEncoder;
  #socket: Socket | undefined;
  #buffer = Buffer.alloc(0);
  #closed = false;

  private constructor(encode: NamedPipeFrameEncoder) {
    this.#encode = encode;
  }

  public static async connect(
    pipeName: string,
    encode: NamedPipeFrameEncoder,
    deadlineMs?: number,
  ): Promise<NamedPipeTransport> {
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(pipeName)) throw new Error("invalid_pipe_name");
    if (deadlineMs !== undefined && (!Number.isSafeInteger(deadlineMs) || deadlineMs <= Date.now()))
      throw new Error("bridge_connect_deadline_exceeded");
    const transport = new NamedPipeTransport(encode);
    const path = `\\\\.\\pipe\\${pipeName}`;
    const socket = createConnection(path);
    transport.#socket = socket;
    socket.on("data", (chunk: Buffer) => transport.receive(chunk));
    socket.on("close", () => transport.close("pipe_closed"));
    socket.on("error", (error: NodeJS.ErrnoException) => transport.close(`pipe_error:${error.code ?? "unknown"}`));
    await new Promise<void>((resolvePromise, reject) => {
      let settled = false;
      const finish = (error?: Error): void => {
        if (settled) return;
        settled = true;
        if (timer !== undefined) clearTimeout(timer);
        socket.off("connect", onConnect);
        socket.off("error", onError);
        if (error === undefined) resolvePromise();
        else reject(error);
      };
      const onConnect = (): void => finish();
      const onError = (error: Error): void => finish(error);
      const timer =
        deadlineMs === undefined
          ? undefined
          : setTimeout(() => {
              transport.close("bridge_connect_deadline_exceeded");
              finish(new Error("bridge_connect_deadline_exceeded"));
            }, deadlineMs - Date.now());
      socket.once("connect", onConnect);
      socket.once("error", onError);
    });
    return transport;
  }

  public get connected(): boolean {
    return !this.#closed && this.#socket?.destroyed === false;
  }

  /** Read-only probe: remaining listeners on the transport's own event surface. */
  public eventListenerCount(channel: "data" | "message" | "frameStage" | "close"): number {
    return this.#events.listenerCount(channel);
  }

  /** Read-only probe: remaining listeners on the underlying socket. */
  public socketListenerCount(channel: "data" | "close" | "error"): number {
    return this.#socket?.listenerCount(channel) ?? 0;
  }

  /** Content-free signal that the underlying socket delivered an inbound chunk. */
  public onData(listener: () => void): () => void {
    this.#events.on("data", listener);
    return () => this.#events.off("data", listener);
  }

  public onMessage(listener: (json: string) => void): () => void {
    this.#events.on("message", listener);
    return () => this.#events.off("message", listener);
  }

  /** Content-free framing stages; never includes pipe names, lengths, or payload data. */
  public onFrameStage(listener: (stage: NamedPipeFrameStage) => void): () => void {
    this.#events.on("frameStage", listener);
    return () => this.#events.off("frameStage", listener);
  }

  public onClose(listener: (reasonCode: string) => void): () => void {
    this.#events.on("close", listener);
    return () => this.#events.off("close", listener);
  }

  public send(value: unknown): void {
    if (!this.connected || this.#socket === undefined) throw new Error("pipe_disconnected");
    const json = this.#encode(value);
    const payload = Buffer.from(json, "utf8");
    if (payload.byteLength > MAX_MESSAGE_BYTES) throw new Error("message_too_large");
    const header = Buffer.allocUnsafe(4);
    header.writeInt32LE(payload.byteLength, 0);
    try {
      this.#socket.write(Buffer.concat([header, payload]), (error) => {
        this.#events.emit("frameStage", error == null ? "pipe_write_completed" : "pipe_write_failed");
      });
    } catch (error) {
      this.#events.emit("frameStage", "pipe_write_failed");
      throw error;
    }
  }

  public close(reasonCode = "local_close"): void {
    if (this.#closed) return;
    this.#closed = true;
    this.#socket?.destroy();
    this.#events.emit("close", reasonCode);
    // A bounded close leaves no listener behind: the connect-time socket
    // subscriptions (data/close/error) and every external subscription are
    // released after the emit, so onClose subscribers still see the close
    // exactly once and the cancel functions they already hold become no-ops.
    this.#socket?.removeAllListeners();
    this.#events.removeAllListeners();
  }

  private receive(chunk: Buffer): void {
    this.#events.emit("data");
    this.#events.emit("frameStage", "pipe_bytes_received");
    this.#buffer = Buffer.concat([this.#buffer, chunk]);
    while (this.#buffer.byteLength >= 4) {
      const length = this.#buffer.readInt32LE(0);
      if (length <= 0 || length > MAX_MESSAGE_BYTES) {
        this.close("invalid_frame_length");
        return;
      }
      this.#events.emit("frameStage", "pipe_frame_header_accepted");
      if (this.#buffer.byteLength < 4 + length) return;
      this.#events.emit("frameStage", "pipe_frame_payload_complete");
      const payload = this.#buffer.subarray(4, 4 + length);
      this.#buffer = this.#buffer.subarray(4 + length);
      this.#events.emit("message", payload.toString("utf8"));
      this.#events.emit("frameStage", "pipe_frame_dispatched");
    }
  }
}
