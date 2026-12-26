import { Search } from 'lucide-react';
import type { RefObject } from 'react';
import { EmptyState } from '@/web/components/states';
import { Button } from '@/web/components/ui/button';
import { InputGroup, InputGroupAddon, InputGroupInput } from '@/web/components/ui/input-group';

interface ListSearchProps {
  ref: RefObject<HTMLInputElement | null>;
  /** What the list has, in small letters: "payees". */
  what: string;
  value: string;
  onChange: (text: string) => void;
}

/** The field above a list of records that leaves the ones that fit. */
export const ListSearch = ({ ref, what, value, onChange }: ListSearchProps) => (
  <InputGroup className="w-full sm:w-72">
    <InputGroupAddon>
      <Search aria-hidden />
    </InputGroupAddon>
    <InputGroupInput
      ref={ref}
      type="search"
      aria-label={`Search ${what}`}
      placeholder={`Search ${what}`}
      value={value}
      onChange={(event) => onChange(event.target.value)}
    />
  </InputGroup>
);

/**
 * How many a search leaves of a list with an order of its own, which cannot be changed while some of
 * it is out of sight. It is always there, so that a screen reader hears of what comes into it.
 */
export const SearchNote = ({ found, of }: { found: number | null; of: string }) => (
  <output className="self-center text-xs text-muted-foreground">
    {found !== null &&
      `${found.toLocaleString('en-CA')} of ${of}. Clear the search to change their order.`}
  </output>
);

interface NoMatchesProps {
  /** One of what the list has: "payee". */
  noun: string;
  search: string;
  onClear: () => void;
  /** The search field, which takes the focus from the button that goes away. */
  field: RefObject<HTMLInputElement | null>;
}

/** In place of the list when nothing fits. */
export const NoMatches = ({ noun, search, onClear, field }: NoMatchesProps) => (
  <EmptyState
    icon={Search}
    title={`No ${noun} matches “${search.trim()}”`}
    description="Try fewer letters."
    action={
      <Button
        variant="outline"
        onClick={() => {
          onClear();
          field.current?.focus();
        }}
      >
        Clear the search
      </Button>
    }
  />
);
