import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CHAT_MESSAGES_PAGE_LIMIT, fetchOlderMessagesPage } from "../chat-messages-page-api";
import type { BrowserMessageV1 } from "../reference-pipeline-api";

export const INITIAL_VISIBLE_MESSAGES = CHAT_MESSAGES_PAGE_LIMIT;
export const OLDER_MESSAGES_STEP = CHAT_MESSAGES_PAGE_LIMIT;
export const MAX_ENSURE_ORDER_LOADED_PAGES = 20;
export const MAX_LOADED_OLDER_MESSAGES = MAX_ENSURE_ORDER_LOADED_PAGES * OLDER_MESSAGES_STEP;

export function boundOlderMessages(
  messages: readonly BrowserMessageV1[],
  maxLoaded: number = MAX_LOADED_OLDER_MESSAGES,
): readonly BrowserMessageV1[] {
  if (messages.length <= maxLoaded) return messages;
  return Object.freeze(messages.slice(messages.length - maxLoaded));
}

/**
 * Merges an older fetched page with the currently known transcript, deduplicating
 * by opaque handle and sorting ascending by authoritative message order.
 */
export function mergeOlderMessages(
  older: readonly BrowserMessageV1[],
  current: readonly BrowserMessageV1[],
): readonly BrowserMessageV1[] {
  if (older.length === 0) return current;
  const byHandle = new Map<string, BrowserMessageV1>();
  for (const message of older) byHandle.set(message.handle, message);
  for (const message of current) byHandle.set(message.handle, message);
  return Object.freeze([...byHandle.values()].sort((a, b) => a.order - b.order));
}

export function sliceVisibleTail(
  transcript: readonly BrowserMessageV1[],
  visibleLimit: number,
): readonly BrowserMessageV1[] {
  if (transcript.length <= visibleLimit) return transcript;
  return transcript.slice(transcript.length - visibleLimit);
}

export type OlderMessagesController = Readonly<{
  visibleTranscript: readonly BrowserMessageV1[];
  totalCount: number;
  hasMore: boolean;
  loading: boolean;
  error: boolean;
  loadOlder: () => void;
  ensureOrderLoaded: (targetOrder: number) => Promise<void>;
}>;

/**
 * Additive reverse scroll-up history window.
 *
 * - Renders the newest `INITIAL_VISIBLE_MESSAGES` rows immediately so long AIRP
 *   threads never dump hundreds of DOM nodes on arrival.
 * - On scroll-to-top, expands the local window upward first; once exhausted and
 *   if the oldest known message has `order > 0`, fetches the previous page from
 *   `GET /api/tavern/v1/chats/:chatHandle/messages?apiVersion=1&before=<order>&limit=60`.
 * - Never switches pages or discards already-loaded newer messages.
 */
export function useOlderMessages(
  chatHandle: string | null,
  authoritativeTranscript: readonly BrowserMessageV1[],
): OlderMessagesController {
  const [state, setState] = useState<{
    chatHandle: string | null;
    visibleLimit: number;
    fetchedOlder: readonly BrowserMessageV1[];
    remoteExhausted: boolean;
    remoteTotalCount: number | null;
    loading: boolean;
    error: boolean;
  }>({
    chatHandle,
    visibleLimit: INITIAL_VISIBLE_MESSAGES,
    fetchedOlder: [],
    remoteExhausted: false,
    remoteTotalCount: null,
    loading: false,
    error: false,
  });

  const abortRef = useRef<AbortController | null>(null);
  const inFlightRef = useRef(false);
  const stateRef = useRef(state);
  const transcriptRef = useRef(authoritativeTranscript);
  const chatHandleRef = useRef(chatHandle);
  stateRef.current = state;
  transcriptRef.current = authoritativeTranscript;
  chatHandleRef.current = chatHandle;

  // Reset pagination state whenever the active conversation changes.
  useEffect(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    inFlightRef.current = false;
    setState({
      chatHandle,
      visibleLimit: INITIAL_VISIBLE_MESSAGES,
      fetchedOlder: [],
      remoteExhausted: false,
      remoteTotalCount: null,
      loading: false,
      error: false,
    });
    return () => {
      abortRef.current?.abort();
      abortRef.current = null;
      inFlightRef.current = false;
    };
  }, [chatHandle]);

  const active = state.chatHandle === chatHandle ? state : null;
  const fetchedOlder = active?.fetchedOlder ?? [];
  const visibleLimit = active?.visibleLimit ?? INITIAL_VISIBLE_MESSAGES;
  const remoteExhausted = active?.remoteExhausted ?? false;
  const loading = active?.loading ?? false;
  const error = active?.error ?? false;

  const combinedTranscript = useMemo(
    () => mergeOlderMessages(fetchedOlder, authoritativeTranscript),
    [fetchedOlder, authoritativeTranscript],
  );

  const visibleTranscript = useMemo(
    () => sliceVisibleTail(combinedTranscript, visibleLimit),
    [combinedTranscript, visibleLimit],
  );

  const hasHiddenLocal = visibleTranscript.length < combinedTranscript.length;
  const oldestOrder = combinedTranscript.length > 0 ? combinedTranscript[0]!.order : 0;
  const atOlderLimit = fetchedOlder.length >= MAX_LOADED_OLDER_MESSAGES;
  const canFetchRemote = chatHandle !== null && !remoteExhausted && !atOlderLimit && oldestOrder > 0;
  const hasMore = hasHiddenLocal || canFetchRemote;
  const totalCount = Math.max(active?.remoteTotalCount ?? 0, combinedTranscript.length);

  const ensureOrderLoaded = useCallback((targetOrder: number): Promise<void> => {
    const targetChatHandle = chatHandleRef.current;
    if (targetChatHandle === null || !Number.isSafeInteger(targetOrder) || targetOrder < 0) return Promise.resolve();
    const latest = stateRef.current;
    const base =
      latest.chatHandle === targetChatHandle
        ? latest
        : {
            chatHandle: targetChatHandle,
            visibleLimit: INITIAL_VISIBLE_MESSAGES,
            fetchedOlder: [] as readonly BrowserMessageV1[],
            remoteExhausted: false,
            remoteTotalCount: null,
            loading: false,
            error: false,
          };
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    inFlightRef.current = true;
    let fetchedOlder: readonly BrowserMessageV1[] = base.fetchedOlder;
    let remoteExhausted = base.remoteExhausted;
    let remoteTotalCount: number | null = base.remoteTotalCount;
    const visibleLimit = base.visibleLimit;
    let pages = 0;
    setState((prev) => (prev.chatHandle !== targetChatHandle ? prev : { ...prev, loading: true, error: false }));
    const combinedFor = () => mergeOlderMessages(fetchedOlder, transcriptRef.current);
    const finish = (error: boolean): void => {
      if (controller.signal.aborted || chatHandleRef.current !== targetChatHandle) return;
      inFlightRef.current = false;
      if (abortRef.current === controller) abortRef.current = null;
      const combined = combinedFor();
      const firstAtOrAfter = combined.findIndex((message) => message.order >= targetOrder);
      const neededTail = firstAtOrAfter >= 0 ? combined.length - firstAtOrAfter : combined.length;
      const nextVisibleLimit = Math.max(visibleLimit, neededTail);
      setState((prev) => {
        if (prev.chatHandle !== targetChatHandle) return prev;
        const boundedOlder = boundOlderMessages(mergeOlderMessages(prev.fetchedOlder, fetchedOlder));
        return {
          ...prev,
          fetchedOlder: boundedOlder,
          visibleLimit: Math.min(
            Math.max(prev.visibleLimit, nextVisibleLimit),
            boundedOlder.length + transcriptRef.current.length,
          ),
          remoteExhausted: prev.remoteExhausted || remoteExhausted,
          remoteTotalCount: remoteTotalCount ?? prev.remoteTotalCount,
          loading: false,
          error,
        };
      });
    };
    return (async () => {
      try {
        let oldestOrder = combinedFor()[0]?.order ?? 0;
        while (
          oldestOrder > targetOrder &&
          !remoteExhausted &&
          oldestOrder > 0 &&
          pages < MAX_ENSURE_ORDER_LOADED_PAGES &&
          fetchedOlder.length < MAX_LOADED_OLDER_MESSAGES
        ) {
          const page = await fetchOlderMessagesPage(
            targetChatHandle,
            oldestOrder,
            OLDER_MESSAGES_STEP,
            controller.signal,
          );
          if (controller.signal.aborted || chatHandleRef.current !== targetChatHandle) return;
          pages += 1;
          fetchedOlder = boundOlderMessages(mergeOlderMessages(page.messages, fetchedOlder));
          remoteExhausted = !page.hasMore || page.messages.length === 0;
          remoteTotalCount = page.totalCount;
          const nextOldestOrder = combinedFor()[0]?.order ?? 0;
          if (nextOldestOrder >= oldestOrder) {
            oldestOrder = nextOldestOrder;
            break;
          }
          oldestOrder = nextOldestOrder;
        }
        finish(false);
      } catch {
        if (controller.signal.aborted || chatHandleRef.current !== targetChatHandle) return;
        finish(true);
      }
    })();
  }, []);

  const loadOlder = useCallback(() => {
    if (loading || inFlightRef.current) return;
    if (hasHiddenLocal) {
      setState((prev) =>
        prev.chatHandle !== chatHandle
          ? prev
          : { ...prev, visibleLimit: prev.visibleLimit + OLDER_MESSAGES_STEP, error: false },
      );
      return;
    }
    if (!canFetchRemote || chatHandle === null) return;
    const before = oldestOrder;
    const controller = new AbortController();
    abortRef.current?.abort();
    abortRef.current = controller;
    inFlightRef.current = true;
    setState((prev) => (prev.chatHandle !== chatHandle ? prev : { ...prev, loading: true, error: false }));
    void fetchOlderMessagesPage(chatHandle, before, OLDER_MESSAGES_STEP, controller.signal)
      .then((page) => {
        if (controller.signal.aborted) return;
        inFlightRef.current = false;
        setState((prev) => {
          if (prev.chatHandle !== chatHandle) return prev;
          const mergedOlder = boundOlderMessages(mergeOlderMessages(page.messages, prev.fetchedOlder));
          return {
            ...prev,
            fetchedOlder: mergedOlder,
            visibleLimit: Math.min(
              prev.visibleLimit + Math.max(page.messages.length, OLDER_MESSAGES_STEP),
              mergedOlder.length + transcriptRef.current.length,
            ),
            remoteExhausted: !page.hasMore || page.messages.length === 0,
            remoteTotalCount: page.totalCount,
            loading: false,
            error: false,
          };
        });
      })
      .catch(() => {
        if (controller.signal.aborted) return;
        inFlightRef.current = false;
        setState((prev) => (prev.chatHandle !== chatHandle ? prev : { ...prev, loading: false, error: true }));
      });
  }, [canFetchRemote, chatHandle, hasHiddenLocal, loading, oldestOrder]);

  return Object.freeze({
    visibleTranscript,
    totalCount,
    hasMore,
    loading,
    error,
    loadOlder,
    ensureOrderLoaded,
  });
}
