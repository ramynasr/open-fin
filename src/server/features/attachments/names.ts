import { type AttachmentType, attachmentTypes } from '../../../shared/attachments.ts';

const ascii = (start: Buffer, from: number, to: number) => start.toString('latin1', from, to);
const heicBrands = ['heic', 'heix', 'heim', 'heis', 'hevc', 'hevx', 'mif1', 'msf1'];

/** What the first bytes of a file say that it is. What its name says does not count. */
export function typeOf(start: Buffer): AttachmentType | null {
  if (ascii(start, 0, 5) === '%PDF-') return 'application/pdf';
  if (ascii(start, 0, 3) === '\xff\xd8\xff') return 'image/jpeg';
  if (ascii(start, 0, 8) === '\x89PNG\r\n\x1a\n') return 'image/png';
  if (['GIF87a', 'GIF89a'].includes(ascii(start, 0, 6))) return 'image/gif';
  if (ascii(start, 0, 4) === 'RIFF' && ascii(start, 8, 12) === 'WEBP') return 'image/webp';
  const isHeic = ascii(start, 4, 8) === 'ftyp' && heicBrands.includes(ascii(start, 8, 12));
  return isHeic ? 'image/heic' : null;
}
/** How many bytes `typeOf` looks at. */
export const startBytes = 12;

/**
 * The name to show and to save under: without folders or characters that nobody can see, not too long,
 * and with an ending that fits what the file is. "photo.html" that is an image becomes
 * "photo.html.png".
 */
export function cleanName(name: string, type: AttachmentType): string {
  const last = name.normalize('NFC').split(/[/\\]/).at(-1) ?? '';
  const visible = last
    .replaceAll(/[\p{C}\p{Zl}\p{Zp}]/gu, '')
    .replaceAll(/[<>:"|?*]/g, '_')
    .replace(/^[\s.]+/, '')
    .trimEnd();
  const endings: readonly string[] = attachmentTypes[type];
  const [, ending = ''] = /\.([a-z0-9]+)$/i.exec(visible) ?? [];
  const fits = endings.includes(ending.toLowerCase());
  const base = fits ? visible.slice(0, -ending.length - 1) : visible;
  const short = [...base].slice(0, 100).join('').trim() || 'File';
  return `${short}.${fits ? ending : endings[0]}`;
}

/** Has the browser save a file under this name, whatever is in it. */
export function savedAs(name: string): string {
  const plain = name.replaceAll(/[^\w .()-]/g, '_');
  const encoded = encodeURIComponent(name.toWellFormed()).replaceAll(
    /['()*]/g,
    (sign) => `%${sign.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `attachment; filename="${plain}"; filename*=UTF-8''${encoded}`;
}
