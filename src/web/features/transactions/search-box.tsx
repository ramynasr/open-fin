import { Autocomplete } from '@base-ui/react/autocomplete';
import { Search, X } from 'lucide-react';
import {
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { today } from '@/shared/dates';
import { changeFilter, type Filter, filterToParams } from '@/shared/filters';
import { searchNames } from '@/shared/search/names';
import { parseSearch } from '@/shared/search/parse';
import { printSearch } from '@/shared/search/print';
import { suggest } from '@/shared/search/suggest';
import { type Option, OptionPopup, OptionRow } from '@/web/components/option-picker';
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from '@/web/components/ui/input-group';
import { useReference } from '@/web/lib/reference';
import { SearchHelp } from './search-help';

/** How long typing has to stop before the search runs, and before a mistake in it is pointed out. */
const pause = 250;
const patience = 1000;

const noReference = { accounts: [], categories: [], tags: [], payees: [] };
const keyOf = (filter: Filter) => JSON.stringify(filterToParams(filter));

interface SearchBoxProps {
  value: Filter;
  /** Gets how to change the filter there is, once typing pauses. */
  onChange: (change: (previous: Filter) => Filter) => void;
  /** The page is about one account, which a search cannot change. */
  isOneAccount?: boolean;
}

/**
 * The whole filter as text, to type and to change. What is typed stays as it is, until the filter
 * changes somewhere else. A search with a mistake in it does not run: the list stays as it was.
 */
export function SearchBox({ value, onChange, isOneAccount = false }: SearchBoxProps) {
  const reference = useReference();
  const names = useMemo(() => searchNames(reference.data ?? noReference), [reference.data]);
  // Without the names, the text would show ids for a moment.
  const isReady = reference.data !== undefined || reference.isError;

  /** What was typed, while it stands for the filter or is on its way there. */
  const [draft, setDraft] = useState<string | null>(null);
  /** The filter this box asked for last, which comes back as `value` a moment later. */
  const [sent, setSent] = useState(value);
  const [seen, setSeen] = useState(value);
  if (keyOf(value) !== keyOf(seen)) {
    setSeen(value);
    if (keyOf(value) !== keyOf(sent)) {
      setSent(value);
      setDraft(null);
    }
  }
  const [caret, setCaret] = useState(0);
  const [isOpen, setIsOpen] = useState(false);
  const [isTold, setIsTold] = useState(false);
  const [highlighted, setHighlighted] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  const messageId = useId();

  const printed = useMemo(
    () => (isReady ? printSearch(value, names) : (value.text ?? '')),
    [isReady, value, names],
  );
  const text = draft ?? printed;
  const on = { names, today: today(), isOneAccount };
  const { filter, problems } = parseSearch(text, on);
  const [problem, ...others] = draft === null ? [] : problems;
  const suggestions = isOpen ? suggest(text, caret, on) : [];
  const isListed = suggestions.length > 0;

  function edit(next: string) {
    setDraft(next);
    setIsTold(false);
  }
  /** Runs the search as it is, or does nothing when there is a problem. */
  function search() {
    if (draft === null || problem || keyOf(filter) === keyOf(sent)) return;
    setSent(filter);
    onChange((previous) => changeFilter(previous, sent, filter));
  }
  const searchLater = useEffectEvent(search);
  // biome-ignore lint/correctness/useExhaustiveDependencies: each change starts the pauses again
  useEffect(() => {
    const timers = [
      setTimeout(() => searchLater(), pause),
      setTimeout(() => setIsTold(true), patience),
    ];
    return () => timers.forEach(clearTimeout);
  }, [draft]);

  /** Where the caret goes once the text of a suggestion is in the field. */
  const nextCaret = useRef<number | null>(null);
  useLayoutEffect(() => {
    if (nextCaret.current === null) return;
    field.current?.setSelectionRange(nextCaret.current, nextCaret.current);
    nextCaret.current = null;
  });

  const isWrong = isTold && problem !== undefined;
  return (
    <div className="w-full min-w-0 sm:max-w-lg sm:flex-1 sm:basis-80">
      <Autocomplete.Root<Option>
        items={suggestions.map(({ label, detail, text }) => ({
          value: text,
          label,
          ...(detail && { path: [detail] }),
        }))}
        itemToStringValue={(option) => option.value}
        filter={null}
        value={text}
        open={isListed}
        onOpenChange={(open) => setIsOpen(open)}
        onItemHighlighted={(option) => setHighlighted(option !== undefined)}
        onValueChange={(next, { reason }) => {
          // Escape would empty the field.
          if (reason === 'escape-key') return;
          const taken = reason === 'item-press' && suggestions.find((item) => item.text === next);
          const at = taken ? taken.caret : (field.current?.selectionStart ?? next.length);
          if (taken) nextCaret.current = at;
          setCaret(at);
          setIsOpen(true);
          edit(next);
        }}
      >
        <InputGroup>
          <InputGroupAddon>
            <Search aria-hidden />
          </InputGroupAddon>
          <Autocomplete.Input
            ref={field}
            render={<InputGroupInput />}
            aria-label="Search transactions"
            aria-invalid={isWrong}
            aria-describedby={isWrong ? messageId : undefined}
            placeholder="Search, or try amount:>50"
            readOnly={!isReady}
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            enterKeyHint="search"
            onSelect={(event) => setCaret(event.currentTarget.selectionStart ?? 0)}
            onBlur={() => setIsTold(true)}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing) return;
              if (event.key === 'Enter' && !highlighted) {
                setIsOpen(false);
                setIsTold(true);
                // The first problem is selected, so that typing replaces it.
                if (problem) field.current?.setSelectionRange(problem.start, problem.end);
                else search();
              }
              // Back to the search that is in force, which a second Escape does not clear.
              if (event.key === 'Escape' && !isListed && problem) setDraft(null);
            }}
          />
          <InputGroupAddon align="inline-end" className="gap-0.5">
            {text && (
              <InputGroupButton
                size="icon-xs"
                aria-label="Clear the search"
                onClick={() => {
                  edit('');
                  field.current?.focus();
                }}
              >
                <X aria-hidden />
              </InputGroupButton>
            )}
            <SearchHelp />
          </InputGroupAddon>
        </InputGroup>
        <OptionPopup label="Suggestions" empty={null}>
          {(option: Option) => <OptionRow key={option.value} option={option} isSearching />}
        </OptionPopup>
      </Autocomplete.Root>
      <p
        id={messageId}
        aria-live="polite"
        className="mt-1.5 text-xs text-balance break-words text-destructive empty:hidden"
      >
        {isWrong && problem.message}
        {isWrong && others.length > 0 && ` There is more to correct after that.`}
      </p>
    </div>
  );
}
