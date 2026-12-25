import { ChevronDown } from 'lucide-react';
import type { Ref } from 'react';
import { Button } from '@/web/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/web/components/ui/dropdown-menu';
import type { Lookup } from '../transactions/lookup';
import { ruleTemplates, startOf } from './templates';
import type { RuleValues } from './values';

/** Rules to start from. Choosing one only fills in the form. */
export function TemplateMenu({
  ref,
  lookup,
  onChoose,
}: {
  ref: Ref<HTMLButtonElement>;
  lookup: Lookup;
  onChoose: (start: Partial<RuleValues>) => void;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button ref={ref} variant="outline" />}>
        Ready-made
        <ChevronDown />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-80 max-w-(--available-width)">
        {ruleTemplates.map((template) => (
          <DropdownMenuItem
            key={template.title}
            className="flex-col items-start gap-0"
            onClick={() => onChoose(startOf(template, lookup))}
          >
            <span className="font-medium">{template.title}</span>{' '}
            <span className="text-xs text-muted-foreground">{template.hint}</span>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
