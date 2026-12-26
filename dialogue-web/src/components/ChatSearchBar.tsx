import { ChevronDown, ChevronUp, Search, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { CHAT_MESSAGES_SEARCH_MAX_QUERY_LENGTH, searchChatMessages } from "../chat-messages-search-api";
import type { ChatMessagesSearchResponseV1, ChatMessagesSearchHitV1 } from "../chat-messages-search-api";
import type { Messages } from "../i18n";

export type ChatSearchBarProps = Readonly<{
  chatHandle: string;
  labels: Messages;
  onSelectHit: (hit: ChatMessagesSearchHitV1) => void;
}>;

export function ChatSearchBar({ chatHandle, labels, onSelectHit }: ChatSearchBarProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<ChatMessagesSearchResponseV1 | null>(null);
  const [searchError, setSearchError] = useState(false);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const toggleRef = useRef<HTMLButtonElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const onSelectHitRef = useRef(onSelectHit);
  onSelectHitRef.current = onSelectHit;

  const trimmedQuery = query.trim();
  const activeResults =
    results !== null && results.chatHandle === chatHandle && results.query === trimmedQuery ? results : null;

  useEffect(() => {
    if (!open) {
      setResults(null);
      setSearchError(false);
      return;
    }
    inputRef.current?.focus();
  }, [open]);

  useEffect(() => {
    if (!open || trimmedQuery.length === 0 || trimmedQuery.length > CHAT_MESSAGES_SEARCH_MAX_QUERY_LENGTH) {
      setResults(null);
      setSearchError(false);
      setSelectedIndex(0);
      return;
    }
    const controller = new AbortController();
    setSearchError(false);
    void searchChatMessages(chatHandle, trimmedQuery, { signal: controller.signal })
      .then((validated) => {
        if (controller.signal.aborted) return;
        setResults(validated);
        setSearchError(false);
        setSelectedIndex(0);
        const first = validated.hits[0];
        if (first !== undefined) onSelectHitRef.current(first);
      })
      .catch(() => {
        if (controller.signal.aborted) return;
        setResults(null);
        setSearchError(true);
        setSelectedIndex(0);
      });
    return () => controller.abort();
  }, [chatHandle, open, trimmedQuery]);

  const closeBar = useCallback(() => {
    setOpen(false);
    setQuery("");
    setResults(null);
    setSearchError(false);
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

  const counter = searchError
    ? labels.failure
    : activeResults === null
      ? ""
      : activeResults.hits.length === 0
        ? labels.chatSearchNoResults
        : `${selectedIndex + 1} / ${activeResults.totalMatches}`;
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
