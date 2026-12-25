import { Moon, Sun } from 'lucide-react';
import { Button } from '@/web/components/ui/button';
import { setTheme, useTheme } from '@/web/lib/theme';

export function ThemeToggle() {
  const next = useTheme() === 'dark' ? 'light' : 'dark';
  const Icon = next === 'dark' ? Moon : Sun;
  const label = `Use ${next} theme`;
  return (
    <Button
      variant="ghost"
      size="icon-lg"
      className="max-md:size-11"
      aria-label={label}
      title={label}
      onClick={() => setTheme(next)}
    >
      <Icon />
    </Button>
  );
}
