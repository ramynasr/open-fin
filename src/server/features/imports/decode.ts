import { fail } from '../../lib/errors.ts';

export const refuseFile = (message: string): never =>
  fail(422, message, { code: 'unreadable_file' });

/** What other files start with that people try to import, as Latin-1 text. */
const strangers: [string, string][] = [
  ['%PDF', 'This is a PDF. Download the transactions as CSV, OFX or QFX instead.'],
  ['PK\u0003\u0004', 'This is a spreadsheet. Save it as CSV first.'],
  ['\u00d0\u00cf\u0011\u00e0', 'This is a spreadsheet. Save it as CSV first.'],
];

/** The text of a file. Files without a mark that are not UTF-8 are taken for Windows-1252. */
export function decode(bytes: Uint8Array): { text: string; format: 'csv' | 'ofx' } {
  const signature = String.fromCharCode(...bytes.subarray(0, 4));
  const stranger = strangers.find(([start]) => start === signature);
  if (stranger) refuseFile(stranger[1]);
  const text = decodeText(bytes);
  if (text.trim() === '') refuseFile('This file is empty');
  const start = text.slice(0, 1000);
  if (/^\s*<(?:!doctype\s+)?html/i.test(start)) {
    refuseFile('This is a web page, not a file with transactions');
  }
  if (text.includes('\0')) refuseFile('This file does not hold text');
  return { text, format: /OFXHEADER|<OFX>/i.test(start) ? 'ofx' : 'csv' };
}

function decodeText(bytes: Uint8Array): string {
  const [first, second] = bytes;
  if (first === 0xff && second === 0xfe) return new TextDecoder('utf-16le').decode(bytes);
  if (first === 0xfe && second === 0xff) return new TextDecoder('utf-16be').decode(bytes);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('windows-1252').decode(bytes);
  }
}
