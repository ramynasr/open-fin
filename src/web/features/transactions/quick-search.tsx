import { Search } from 'lucide-react';
import { useEffect, useEffectEvent, useState } from 'react';
import { InputGroup, InputGroupAddon, InputGroupInput } from '@/web/components/ui/input-group';

const pause = 250;

interface QuickSearchProps {
  value: string | undefined;
  /** Gets the text once typing pauses. */
  onChange: (text: string | undefined) => void;
}

/** Text to search the register for, as it is typed. */
export function QuickSearch({ value = '', onChange }: QuickSearchProps) {
  const [text, setText] = useState(value);
  /** The text that was searched for last, which comes back as `value` a moment later. */
  const [sent, setSent] = useState(value);
  const [seen, setSeen] = useState(value);
  if (value !== seen) {
    setSeen(value);
    if (value !== sent) {
      setText(value);
      setSent(value);
    }
  }

  function search() {
    const next = text.trim();
    if (next === sent) return;
    setSent(next);
    onChange(next || undefined);
  }
  const searchLater = useEffectEvent(search);
  // biome-ignore lint/correctness/useExhaustiveDependencies: each change starts the pause again
  useEffect(() => {
    const timer = setTimeout(() => searchLater(), pause);
    return () => clearTimeout(timer);
  }, [text]);

  return (
    <InputGroup className="w-full sm:w-64">
      <InputGroupAddon>
        <Search aria-hidden />
      </InputGroupAddon>
      <InputGroupInput
        type="search"
        aria-label="Search transactions"
        placeholder="Search payees and notes"
        value={text}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter') search();
        }}
      />
    </InputGroup>
  );
}
