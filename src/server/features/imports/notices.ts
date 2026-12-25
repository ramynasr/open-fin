import type { NoticeContent } from '../../lib/notices.ts';
import { defineKind } from '../../lib/notices.ts';
import { readFolderNeeds } from './folder.ts';

const link = '/settings/import';

/** The kind of notice about the watched folder. It is registered in routes.ts. */
export const importFolderNews = defineKind({
  id: 'import_folder',
  name: 'Watched folder needs you',
  summary:
    'A file from your watched folder waits for you or could not be read, or the folder itself cannot be read.',
  tells: 'each',
  fields: {},
  look({ db }) {
    const { fault, unread, waiting } = readFolderNeeds(db);
    return [
      ...(fault
        ? [
            {
              ...{ subject: 'folder', period: String(fault.since), link },
              title: 'Your watched folder cannot be read',
              text: [`${fault.text} No statement comes in from it until that is solved.`],
            },
          ]
        : []),
      ...unread.map(({ id, size, name, problem }) => ({
        // Not its time, which changes without its content when it is synced or copied.
        ...{ subject: `file:${id}`, period: String(size), link },
        title: `${name} could not be read`,
        text: [problem ?? ''],
      })),
      ...waiting.map(({ id, fileHash, name }) => ({
        // By its content: after a restore the same file is read again, as another import.
        subject: `import:${fileHash}`,
        title: `${name} waits for you`,
        text: ['It was read from your watched folder and is not saved yet.'],
        link: `${link}/${id}`,
      })),
    ];
  },
  sumUp: (rest): NoticeContent[] => [
    {
      title: `${rest.length.toLocaleString('en-CA')} more files from your watched folder`,
      text: [],
      link,
    },
  ],
});
