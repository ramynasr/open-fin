import { z } from 'zod';
import { idSchema } from './ids.ts';
import { type Currency, currencies, currencySchema, moneySchema } from './money.ts';

/**
 * What a notice says, in pieces. Amounts and dates stay facts, so that the page can write them the way
 * it writes all others, and hide the amounts when the owner asks for that.
 */
const notePart = z.union([
  z.string(),
  z.strictObject({ amount: moneySchema, currency: currencySchema }),
  z.strictObject({ date: z.iso.date() }),
]);
export type NoticeText = z.infer<typeof notePart>[];
export const noticeText = z.array(notePart);

/** The pages of the app that a notice can lead to, by the first part of their address. */
export const linkedPages = [
  ...(['accounts', 'calendar', 'goals', 'plan', 'recurring', 'reports'] as const),
  ...(['settings', 'spending', 'trackers', 'transactions'] as const),
];

/** Whether a link leads to a page of this app, and not to anywhere else. */
export function isPageLink(link: string): boolean {
  const app = 'http://app.invalid';
  // Read as a browser does, for which `/\host` and a tab after the slash lead to another site too.
  const url = link.startsWith('/') && URL.canParse(link, app) ? new URL(link, app) : null;
  const page = url?.origin === app && url.pathname.split('/')[1];
  return linkedPages.some((known) => known === page);
}

export interface Notice {
  id: string;
  /** Which kind of notice it is, for example `large_expense`. */
  kind: string;
  /** Never holds an amount. */
  title: string;
  text: NoticeText;
  /** The page of the app that shows the cause. Never one outside the app. */
  link: string | null;
  createdAt: string;
  readAt: string | null;
}

/** `GET /api/notifications` */
export const noticeListQuery = z.object({
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});
export interface NoticeList {
  /** Newest first. */
  items: Notice[];
  nextCursor: string | null;
}

/** `GET /api/notifications/unread` */
export interface UnreadCount {
  count: number;
}

/** `PATCH /api/notifications/:id` */
export const noticeUpdate = z.strictObject({ isRead: z.boolean() });

/** `POST /api/notifications/read`: this one and all before it, so none that nobody has seen yet. */
export const noticesRead = z.strictObject({ upTo: idSchema });

interface FieldText {
  label: string;
  hint?: string;
}
/** A setting of a kind. The settings page makes its forms from these, so a kind needs no code there. */
export type NoticeField =
  /** An amount for each currency, never below zero. */
  | (FieldText & { type: 'amounts'; default: Record<Currency, number> })
  | (FieldText & {
      type: 'number';
      unit: string;
      /** The unit behind a 1, if that is another word. */
      unitOfOne?: string;
      min: number;
      max: number;
      default: number;
    })
  /** Accounts that hold money. Null is all of them, also those that are added later. */
  | (FieldText & { type: 'accounts'; default: null });
export type NoticeFields = Record<string, NoticeField>;

interface FieldValues {
  amounts: Record<Currency, number>;
  number: number;
  accounts: string[] | null;
}
export type FieldValue = FieldValues[NoticeField['type']];
/** The settings that go with some fields. */
export type SettingsOf<Fields extends NoticeFields> = {
  [Name in keyof Fields]: FieldValues[Fields[Name]['type']];
};

/** Reads one setting. The form and the API both check with it. */
export function fieldSchema(field: NoticeField): z.ZodType<FieldValue> {
  switch (field.type) {
    case 'amounts':
      return z.strictObject(
        Object.fromEntries(
          currencies.map((currency) => [
            currency,
            z.int('Enter an amount').min(0, 'Enter an amount of zero or more'),
          ]),
        ) as Record<Currency, z.ZodInt>,
      );
    case 'number': {
      const { min, max } = field;
      const message = `Enter a whole number from ${min} to ${max}`;
      return z.int(message).min(min, message).max(max, message);
    }
    case 'accounts':
      return z.array(idSchema).min(1, 'Choose at least one account').nullable();
  }
}

/** Only the settings that change. A name that the kind does not have is refused. */
export const settingsSchema = (fields: NoticeFields) =>
  z
    .strictObject(
      Object.fromEntries(Object.entries(fields).map(([name, field]) => [name, fieldSchema(field)])),
    )
    .partial();

/** The stored settings, with the default for each that is missing or cannot be read. */
export const readSettings = <Fields extends NoticeFields>(
  fields: Fields,
  stored: unknown,
): SettingsOf<Fields> => {
  const values = z.record(z.string(), z.unknown()).safeParse(stored).data ?? {};
  return Object.fromEntries(
    Object.entries(fields).map(([name, field]) => {
      const { success, data } = fieldSchema(field).safeParse(values[name]);
      return [name, success ? data : field.default];
    }),
  ) as SettingsOf<Fields>;
};

/** A kind of notice as the settings page shows it. */
export interface NoticeKindSettings {
  id: string;
  name: string;
  /** One sentence on what it tells. */
  summary: string;
  isOn: boolean;
  fields: NoticeFields;
  settings: Record<string, FieldValue>;
  /** Stands for these settings. Send it back with a change to them. */
  version: string;
  /** Chosen accounts that no longer exist. With all of them gone, the kind has nothing to look at. */
  missingAccounts: string[];
}

/** `GET /api/notifications/settings` */
export interface NoticeSettings {
  isPaused: boolean;
  /** By name. */
  kinds: NoticeKindSettings[];
}

/** `PATCH /api/notifications/settings` */
export const pauseUpdate = z.strictObject({ isPaused: z.boolean() });

/**
 * `PATCH /api/notifications/settings/:kind`. What `settings` may hold depends on the kind. `version` is
 * the one of the settings that were changed: a 409 `settings_outdated` says that they are others now.
 */
export const kindUpdate = z
  .strictObject({
    isOn: z.boolean(),
    settings: z.record(z.string(), z.unknown()),
    version: z.string(),
  })
  .partial()
  .refine(({ settings, version }) => !settings || version !== undefined, {
    message: 'Say which version of the settings this changes',
    path: ['version'],
  });
export type KindUpdate = z.infer<typeof kindUpdate>;
