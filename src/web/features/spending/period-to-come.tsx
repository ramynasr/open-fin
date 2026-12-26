import { useNavigate } from '@tanstack/react-router';
import { useEffect, useState } from 'react';
import { periodUnit } from '@/shared/dates';
import { periodLabel } from '@/web/features/reports/report-search';

interface PeriodToComeProps {
  /** The period in the URL, if any. */
  asked: string | undefined;
  /** The one that the server answered with, once it has. In place of one to come it is the current one. */
  shown: string | undefined;
}

/**
 * Puts the period that is shown in the URL, where a link asked for one to come, and says so until
 * another is chosen.
 */
export function PeriodToCome({ asked, shown }: PeriodToComeProps) {
  const navigate = useNavigate();
  const [replaced, setReplaced] = useState<{ asked: string; shown: string } | null>(null);
  const isToCome = asked !== undefined && shown !== undefined && asked > shown;
  useEffect(() => {
    if (!isToCome) {
      setReplaced((last) => (last?.shown === asked ? last : null));
      return;
    }
    setReplaced({ asked, shown });
    void navigate({
      to: '.',
      search: ((previous: object) => ({ ...previous, period: shown })) as never,
      replace: true,
      resetScroll: false,
    });
  }, [isToCome, asked, shown, navigate]);
  if (!replaced) return null;
  return (
    <p role="status" className="mb-6 text-muted-foreground">
      {`${unitNames[periodUnit(replaced.shown)]} to come are not shown. This is ${periodLabel(replaced.shown)} in place of ${periodLabel(replaced.asked)}.`}
    </p>
  );
}

const unitNames = { month: 'Months', quarter: 'Quarters', year: 'Years' } as const;
