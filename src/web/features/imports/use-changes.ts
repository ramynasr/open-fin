import { useState } from 'react';
import type {
  BankMapping,
  CsvMapping,
  ImportMapping,
  ImportPreview,
  ImportSetup,
} from '@/shared/imports';
import { missingHalf } from './column-roles';
import { type Decision, type SetupChange, useChangePreview } from './queries';

type Edit = (mapping: ImportMapping) => ImportMapping;

const withEdits = (mapping: ImportMapping | null, edits: Edit[]) =>
  mapping && edits.reduce((now, edit) => edit(now), mapping);

/** All that the owner can change about a waiting import. */
export interface Changes {
  /** The preview with the changes the server does not have yet. */
  shown: ImportPreview;
  isPending: boolean;
  /** The column that a half made change still needs. The server does not know of the change. */
  half: ReturnType<typeof missingHalf>;
  /** Takes the half made change back. */
  forget: () => void;
  /** Reads the file another way. `answers` are the questions that are settled by that. */
  read: (edit: Edit, answers?: ImportSetup['answers']) => void;
  setUp: (setup: SetupChange) => void;
  /** Has the import worked out again, with nothing changed. */
  catchUp: () => void;
  /** `seen` is the plan of the rows on screen, which the decision is about. */
  decide: (decision: Decision, seen: string) => void;
}

export function useChanges(preview: ImportPreview): Changes {
  const { setUp, catchUp, decide, shown: sent, isPending } = useChangePreview(preview);
  const [halfMade, setHalfMade] = useState<Edit[]>([]);
  const mapping = withEdits(sent.mapping, halfMade);
  return {
    shown: { ...sent, mapping },
    isPending,
    half: halfOf(mapping),
    forget: () => setHalfMade([]),
    read: (edit, answers) => {
      const edits = [...halfMade, edit];
      if (halfOf(withEdits(sent.mapping, edits))) {
        setHalfMade(edits);
        return;
      }
      setHalfMade([]);
      setUp((latest) => ({
        ...{ mapping: withEdits(latest.mapping, edits) ?? undefined },
        ...(answers && { answers }),
      }));
    },
    ...{ setUp, catchUp, decide },
  };
}

const halfOf = (mapping: ImportMapping | null) =>
  mapping?.format === 'csv' ? missingHalf(mapping) : null;

/** An edit to how the file of a bank is read. The app's own export has nothing to change. */
export const editBank =
  (edit: (mapping: BankMapping) => BankMapping): Edit =>
  (mapping) =>
    mapping.format === 'open-fin' ? mapping : edit(mapping);

/** An edit that only a CSV file can have. */
export const editCsv =
  (edit: (mapping: CsvMapping) => CsvMapping): Edit =>
  (mapping) =>
    mapping.format === 'csv' ? edit(mapping) : mapping;
