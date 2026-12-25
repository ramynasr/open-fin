import type { ComponentProps } from 'react';
import { Input } from '@/web/components/ui/input';

/** `current` offers what the browser has saved, `new` lets it think of one. */
export function PasswordInput({
  kind,
  ...props
}: ComponentProps<typeof Input> & { kind: 'current' | 'new' }) {
  return (
    <Input
      type="password"
      autoComplete={`${kind}-password`}
      autoCapitalize="none"
      spellCheck={false}
      {...props}
    />
  );
}

/** Password managers save a password under a name. There is only one here, so nobody types it. */
export const NameForPasswordManager = () => (
  <input type="text" name="username" autoComplete="username" value="Open Fin" readOnly hidden />
);
