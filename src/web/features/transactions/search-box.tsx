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
import { flushSync } from 'react-dom';
import { changeFilter, type Filter, filterToParams } from '@/shared/filters';
import { parseSearch } from '@/shared/search/parse';
import { printSearch } from '@/shared/search/print';
import { scan } from '@/shared/search/scan';
import { suggest } from '@/shared/search/suggest';
import { hiddenAmount, useAmountsHidden } from '@/web/components/money';
import { type Option, OptionPopup, OptionRow } from '@/web/components/option-picker';
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from '@/web/components/ui/input-group';
import { useToday } from '@/web/lib/today';
import { SearchHelp } from './search-help';
import { useSearchNames } from './search-names';

/** How long typing has to stop before the search runs, and before a mistake in it is pointed out. */
const pause = 250;
const patience = 1000;

const keyOf = (filter: Filter) => JSON.stringify(filterToParams(filter));

const shorten = (text: string) => (text.length > 80 ? `${text.slice(0, 80)}…` : text);

/** The amounts of a search, such as "50..100" in "tea amount:50..100", as dots. */
export function withoutAmounts(search: string) {
  const { terms, problems } = scan(search);
  const amounts = terms.filter(({ field }) => field === 'amount');
  return amounts.reduceRight((text, { start, end, isNegated, field }) => {
    // What was typed after a space can be a part of it, as in "amount:50 to 100", which does not run.
    const last = Math.max(end, ...problems.map((one) => (one.start === start ? one.end : 0)));
    const rest = text.slice(last).replace(/^(\s+[$\d.,<>=-]*\d[\d.,]*(?!\S))+/, '');
    return `${text.slice(0, start)}${isNegated ? '-' : ''}${field}:${hiddenAmount}${rest}`;
  }, search);
}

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
  const { names, isReady } = useSearchNames();

  /** What was typed, while it stands for the filter or is on its way there. */
  const [draft, setDraft] = useState<string | null>(null);
  /** The filter this box asked for last, which comes back as `value` a moment later. */
  const [sent, setSent] = useState(value);
  const [seen, setSeen] = useState(value);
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
  const on = { names, today: useToday(), isOneAccount };
  const { filter, problems } = parseSearch(text, on);
  const [problem, ...others] = draft === null ? [] : problems;
  const isWaiting = draft !== null && !problem && keyOf(filter) !== keyOf(sent);
  if (keyOf(value) !== keyOf(seen)) {
    setSeen(value);
    if (keyOf(value) !== keyOf(sent)) {
      setSent(value);
      // What was typed just before, for example before a chip was pressed, still counts.
      setDraft(isWaiting ? printSearch(changeFilter(value, sent, filter), names) : null);
    }
  }
  // To change a search one has to see it, so its amounts show while the field has the focus.
  const isHidden = useAmountsHidden();
  const [hasFocus, setHasFocus] = useState(false);
  const inForce = isHidden ? withoutAmounts(printed) : printed;
  const suggestions = isOpen ? suggest(text, caret, on) : [];
  const isListed = suggestions.length > 0;

  function edit(next: string) {
    setDraft(next);
    // An input method that is cancelled gives the same text again, and then no pause starts.
    if (next !== text) setIsTold(false);
  }
  /** Runs the search as it is, or does nothing when there is a problem. */
  function search() {
    if (!isWaiting) return;
    setSent(filter);
    onChange((previous) => changeFilter(previous, sent, filter));
  }
  const searchLater = useEffectEvent(search);
  // A new record can put a mistake right, or give the same text another meaning.
  const meaning = problem ? null : keyOf(filter);
  // biome-ignore lint/correctness/useExhaustiveDependencies: each change starts the pauses again
  useEffect(() => {
    const timers = [
      setTimeout(() => searchLater(), pause),
      setTimeout(() => setIsTold(true), patience),
    ];
    return () => timers.forEach(clearTimeout);
  }, [draft, meaning]);

  /** Where the caret goes once the text of a suggestion is in the field. */
  const nextCaret = useRef<number | null>(null);
  useLayoutEffect(() => {
    if (nextCaret.current === null) return;
    field.current?.setSelectionRange(nextCaret.current, nextCaret.current);
    nextCaret.current = null;
  });

  // While there are values to choose from, it is no mistake that there is none yet.
  const isWrong = isTold && problem !== undefined && !(isListed && problem.start === problem.end);
  return (
    <div className="w-full min-w-0 sm:max-w-lg sm:flex-1 sm:basis-48">
      <Autocomplete.Root<Option>
        items={suggestions.map(({ label, detail, text }) => ({
          value: text,
          label,
          ...(detail && { path: [detail] }),
        }))}
        itemToStringValue={(option) => option.value}
        filter={null}
        value={isHidden && !hasFocus ? withoutAmounts(text) : text}
        open={isListed}
        // After a field is chosen, its values are next.
        onOpenChange={(open, { reason }) => {
          if (reason !== 'item-press') setIsOpen(open);
        }}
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
            onFocus={({ currentTarget }) => {
              // Selected again once its amounts are there, so that typing replaces it.
              flushSync(() => setHasFocus(true));
              if (isHidden) currentTarget.select();
            }}
            onBlur={() => {
              setHasFocus(false);
              setIsTold(true);
            }}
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
            <SearchHelp isOneAccount={isOneAccount} />
          </InputGroupAddon>
        </InputGroup>
        <OptionPopup label="Suggestions" empty={null}>
          {(option: Option) => <OptionRow key={option.value} option={option} isSearching />}
        </OptionPopup>
      </Autocomplete.Root>
      <p
        id={messageId}
        aria-live="polite"
        // Always there, because a screen reader may miss the first message of one that is added.
        className="text-xs text-balance break-words text-destructive not-empty:mt-1.5"
      >
        {isWrong && (
          <>
            {problem.message}
            {others.length > 0 && ' There is more to correct after that.'}{' '}
            <strong className="font-semibold">
              This search has not run. The list is still the one{' '}
              {inForce ? `for “${shorten(inForce)}”` : 'without a search'}.
            </strong>
          </>
        )}
      </p>
    </div>
  );
}
