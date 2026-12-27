import { ChevronDown, ChevronUp, Search, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { problemTextWithCode } from "../composed-problem-view";
import { CHAT_MESSAGES_SEARCH_MAX_QUERY_LENGTH, searchChatMessages } from "../chat-messages-search-api";
import type { ChatMessagesSearchResponseV1, ChatMessagesSearchHitV1 } from "../chat-messages-search-api";
import type { Messages } from "../i18n";

export type ChatSearchBarProps = Readonly<{
  chatHandle: string;
  transcriptRevision: string;
  labels: Messages;
  onSelectHit: (hit: ChatMessagesSearchHitV1) => void;
}>;

export type ChatSearchStoredResult = Readonly<{
  response: ChatMessagesSearchResponseV1;
  transcriptRevision: string;
}>;

export function currentChatSearchResults(
  stored: ChatSearchStoredResult | null,
  chatHandle: string,
  query: string,
  transcriptRevision: string,
): ChatMessagesSearchResponseV1 | null {
  if (stored === null) return null;
  if (stored.transcriptRevision !== transcriptRevision) return null;
  if (stored.response.chatHandle !== chatHandle) return null;
  if (stored.response.query !== query) return null;
  return stored.response;
}

export function chatSearchStatusText(
  searchError: unknown,
  activeResults: ChatMessagesSearchResponseV1 | null,
  selectedIndex: number,
  labels: Messages,
): string {
  if (searchError !== null) return problemTextWithCode(labels.failure, searchError, labels);
  if (activeResults === null) return "";
  if (activeResults.hits.length === 0) return labels.chatSearchNoResults;
  return `${selectedIndex + 1} / ${activeResults.totalMatches}`;
}

export function ChatSearchBar({ chatHandle, transcriptRevision, labels, onSelectHit }: ChatSearchBarProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<ChatSearchStoredResult | null>(null);
  const [searchError, setSearchError] = useState<unknown>(null);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const toggleRef = useRef<HTMLButtonElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const onSelectHitRef = useRef(onSelectHit);
  onSelectHitRef.current = onSelectHit;

  const trimmedQuery = query.trim();
  const activeResults = currentChatSearchResults(results, chatHandle, trimmedQuery, transcriptRevision);

  useEffect(() => {
    if (!open) {
      setResults(null);
      setSearchError(null);
      return;
    }
    inputRef.current?.focus();
  }, [open]);

  useEffect(() => {
    if (!open || trimmedQuery.length === 0 || trimmedQuery.length > CHAT_MESSAGES_SEARCH_MAX_QUERY_LENGTH) {
      setResults(null);
      setSearchError(null);
      setSelectedIndex(0);
      return;
    }
    const controller = new AbortController();
    setSearchError(null);
    void searchChatMessages(chatHandle, trimmedQuery, { signal: controller.signal })
      .then((validated) => {
        if (controller.signal.aborted) return;
        setResults({ response: validated, transcriptRevision });
        setSearchError(null);
        setSelectedIndex(0);
        const first = validated.hits[0];
        if (first !== undefined) onSelectHitRef.current(first);
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        setResults(null);
        setSearchError(error);
        setSelectedIndex(0);
      });
    return () => controller.abort();
  }, [chatHandle, open, transcriptRevision, trimmedQuery]);

  const closeBar = useCallback(() => {
    setOpen(false);
    setQuery("");
    setResults(null);
    setSearchError(null);
    setSelectedIndex(0);
    toggleRef.current?.focus();
  }, []);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      closeBar();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [closeBar, open]);

  const selectHitAt = useCallback(
    (index: number) => {
      if (activeResults === null || activeResults.hits.length === 0) return;
      const normalizedIndex =
        ((index % activeResults.hits.length) + activeResults.hits.length) % activeResults.hits.length;
      setSelectedIndex(normalizedIndex);
      const hit = activeResults.hits[normalizedIndex];
      if (hit !== undefined) onSelectHitRef.current(hit);
    },
    [activeResults],
  );

  const counter = chatSearchStatusText(searchError, activeResults, selectedIndex, labels);
  const hasHits = activeResults !== null && activeResults.hits.length > 0;

  return (
    <div className="chat-search-corner" data-testid="chat-search-corner">
      {!open && (
        <button
          ref={toggleRef}
          type="button"
          className="icon-button-small chat-search-toggle"
          aria-label={labels.chatSearchOpen}
          title={labels.chatSearchOpen}
          data-testid="chat-search-toggle"
          onClick={() => setOpen(true)}
        >
          <Search size={16} aria-hidden="true" />
        </button>
      )}
      {open && (
        <div
          className="chat-search-bar"
          role="search"
          aria-label={labels.chatSearchOpen}
          data-testid="chat-search-bar"
          onKeyDown={(event) => {
            if (event.key !== "Escape") return;
            event.stopPropagation();
            closeBar();
          }}
        >
          <input
            ref={inputRef}
            type="search"
            className="form-input chat-search-input"
            aria-label={labels.chatSearchPlaceholder}
            placeholder={labels.chatSearchPlaceholder}
            data-testid="chat-search-input"
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setSelectedIndex(0);
            }}
          />
          <span className="chat-search-counter" role="status" data-testid="chat-search-counter">
            {counter}
          </span>
          {hasHits && (
            <>
              <button
                type="button"
                className="icon-button-small chat-search-action"
                aria-label={labels.chatSearchPrev}
                title={labels.chatSearchPrev}
                data-testid="chat-search-prev"
                onClick={() => selectHitAt(selectedIndex - 1)}
              >
                <ChevronUp size={16} aria-hidden="true" />
              </button>
              <button
                type="button"
                className="icon-button-small chat-search-action"
                aria-label={labels.chatSearchNext}
                title={labels.chatSearchNext}
                data-testid="chat-search-next"
                onClick={() => selectHitAt(selectedIndex + 1)}
              >
                <ChevronDown size={16} aria-hidden="true" />
              </button>
            </>
          )}
          <button
            type="button"
            className="icon-button-small chat-search-action"
            aria-label={labels.close}
            title={labels.close}
            data-testid="chat-search-close"
            onClick={closeBar}
          >
            <X size={16} aria-hidden="true" />
          </button>
        </div>
      )}
    </div>
  );
}
