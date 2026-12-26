import { expect, it } from 'vitest';
import { matchText } from './names.ts';
import { payeeAfter } from './payee-after.ts';

const starts = ['Sent', 'Sent to', 'Dépôt de paie', 'Paie /'].map(matchText);

it.each([
  ['SENT ROBIN PUFFIN K7P2QX', 'Robin Puffin'],
  ['  sent   ROBIN    PUFFIN  ', 'Robin Puffin'],
  ['Sent to: Robin McPuffin', 'Robin McPuffin'],
  ['SENT ROBIN PUFFIN #118 - 0042 AB-1234', 'Robin Puffin'],
  ['SENT - 7781 COPPER KITE HYDRO', 'Copper Kite Hydro'],
  ['SENT 407 TOLLS', '407 Tolls'],
  // As an import writes it.
  ['SENT 3M', '3m'],
  ['SENT 7-CORNERS', '7-Corners'],
  ["SENT L'ÉPICERIE DU CHÊNE LTD.", "L'Épicerie Du Chêne Ltd."],
  // Accents on their own, in the beginning and in the name.
  ['De\u0301po\u0302t de paie E\u0301LOI\u0308SE', 'Éloïse'],
  ['PAIE/ROBIN', null],
  ['PAIE / ROBIN', 'Robin'],
  // Nothing that is a name.
  ['SENT', null],
  ['SENT K7P2QX', null],
  ['SENT ***x0x', null],
  ['SENT 0042', null],
  ['SENT R', null],
  ['SENT - R.', null],
  ['SENT ? !', null],
  // Another word, or another place.
  ['SENTINEL BOOKS', null],
  ['WAS SENT ROBIN', null],
  // A number like that of a card or an account.
  ['SENT 4510123412341234', null],
  ['SENT CARD 4510123412341234', 'Card'],
  ['SENT CARD 4510 1234 1234 1234', 'Card'],
  ['SENT ROBIN 4510123412341234 PUFFIN', null],
  ['SENT ROBIN 4510-1234-1234-123 PUFFIN', null],
  ['SENT ROBIN 4510****1234 PUFFIN', null],
])('takes from %j the payee %j', (text, expected) => {
  expect(payeeAfter(text, starts)).toBe(expected);
});

it('gives no more than a payee can have, whatever the text', () => {
  const name = payeeAfter(`SENT ${'ROBIN '.repeat(160)}`, starts);
  expect(name?.length).toBeLessThanOrEqual(200);
  expect(name).toMatch(/^Robin Robin .*Robin/);
  // Without a word to take off, and with marks that a pattern could try every split of.
  for (const crafted of ['#'.repeat(990), `A${'- '.repeat(490)}!`, '1 '.repeat(490)]) {
    expect(payeeAfter(`SENT ${crafted}`, starts)?.length ?? 0).toBeLessThanOrEqual(200);
  }
});
