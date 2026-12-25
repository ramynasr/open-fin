import { Eye, EyeOff, type LucideIcon, Moon, Sun } from 'lucide-react';
import { useAmountsHidden } from '@/web/components/money';
import { Button } from '@/web/components/ui/button';
import { useSavePreferences } from '@/web/lib/preferences';
import { useTheme } from '@/web/lib/theme';

export function ThemeToggle() {
  const next = useTheme() === 'dark' ? 'light' : 'dark';
  const { mutate } = useSavePreferences();
  return (
    <Toggle
      icon={next === 'dark' ? Moon : Sun}
      label={`Use ${next} theme`}
      onPress={() => mutate({ theme: next })}
    />
  );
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

function Toggle(props: { icon: LucideIcon; label: string; onPress: () => void }) {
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
