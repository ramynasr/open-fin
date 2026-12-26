import { Eye, EyeOff, type LucideIcon, Moon, Sun, SunMoon } from 'lucide-react';
import type { ThemeChoice } from '@/shared/data';
import { useAmountsHidden } from '@/web/components/money';
import { Button } from '@/web/components/ui/button';
import { useSavePreferences } from '@/web/lib/preferences';
import { useNextTheme } from '@/web/lib/theme';

const themes: Record<ThemeChoice, { icon: LucideIcon; label: string }> = {
  light: { icon: Sun, label: 'Use light theme' },
  dark: { icon: Moon, label: 'Use dark theme' },
  system: { icon: SunMoon, label: 'Use the same theme as this device' },
};

export function ThemeToggle() {
  const next = useNextTheme();
  const { mutate } = useSavePreferences();
  return <Toggle {...themes[next]} onPress={() => mutate({ theme: next })} />;
}

/** For when someone else can see the screen. */
export function PrivacyToggle() {
  const isHidden = useAmountsHidden();
  const { mutate } = useSavePreferences();
  return (
    <Toggle
      icon={isHidden ? EyeOff : Eye}
      label={isHidden ? 'Show amounts' : 'Hide amounts'}
      onPress={() => mutate({ hideAmounts: !isHidden })}
    />
  );
}

export function Toggle(props: { icon: LucideIcon; label: string; onPress: () => void }) {
  const { icon: Icon, label, onPress } = props;
  return (
    <Button
      variant="ghost"
      size="icon-lg"
      className="max-md:size-11"
      aria-label={label}
      title={label}
      onClick={onPress}
    >
      <Icon />
    </Button>
  );
}
