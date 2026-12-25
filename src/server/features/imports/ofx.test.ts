import { expect, it } from 'vitest';
import { decode } from './decode.ts';
import { parseOfx } from './ofx.ts';
import { fixture, withinTime } from './testing.ts';

const wrap = (inner: string) =>
  `OFXHEADER:100\n\n<OFX><BANKMSGSRSV1><STMTTRNRS><STMTRS><CURDEF>CAD<BANKACCTFROM><ACCTID>1</BANKACCTFROM>${inner}</STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>`;

it('reads the SGML form, where tags are left open', () => {
  const { rows, balances, periods } = parseOfx(decode(fixture('bank-sgml.ofx')).text);
  const account = { accountKey: '000001110001', currency: 'CAD' };
  expect(rows).toHaveLength(4);
  expect(rows[0]).toEqual({
    ...{ line: 1, ...account, date: '2026-03-02', amount: 215_000, externalId: 'T-0001' },
    ...{ name: 'PUFFIN PAYROLL', description: 'PUFFIN PAYROLL DEPOSIT & THANKS' },
    ...{ checkNumber: null, pending: false, category: null, tags: [], notes: null },
  });
  expect(rows[1]).toMatchObject({ description: 'TINY KETTLE CAFE #118', amount: -475 });
  expect(rows[3]).toMatchObject({ checkNumber: '17', externalId: 'T-0004' });
  expect(balances).toEqual([{ ...account, date: '2026-03-31', balance: 284_050 }]);
  expect(periods).toEqual([{ ...account, from: '2026-03-01', to: '2026-03-31' }]);
});

it('reads the XML form and card statements', () => {
  const { rows, balances } = parseOfx(decode(fixture('card-xml.qfx')).text);
  expect(rows).toMatchObject([
    {
      accountKey: '0000000000004242',
      amount: -7150,
      description: 'CRIMSON FERN BISTRO Café étoile',
    },
    { externalId: 'C-78', amount: 20_000 },
  ]);
  expect(balances).toMatchObject([{ date: '2026-04-30', balance: -31_209 }]);
});

it('reads several accounts in one file', () => {
  const text = wrap('<STMTTRN><DTPOSTED>20260101<TRNAMT>1,50<FITID>A</STMTTRN>');
  const second = text.replace('OFXHEADER:100', '').replace('<ACCTID>1', '<ACCTID>2');
  const { rows } = parseOfx(text.replace('</OFX>', '') + second.replace('<OFX>', ''));
  expect(rows.map(({ accountKey, amount }) => [accountKey, amount])).toEqual([
    ['1', 150],
    ['2', 150],
  ]);
});

it('takes the account of the statement, not the one a payment went to', () => {
  const to = '<BANKACCTTO><ACCTID>999</BANKACCTTO>';
  const { rows } = parseOfx(
    wrap(`<STMTTRN><DTPOSTED>20260101<TRNAMT>-1<FITID>A${to}<NAME>X</STMTTRN>`),
  );
  expect(rows).toMatchObject([{ accountKey: '1', name: 'X' }]);
});

it('leaves investments out and says so', () => {
  const invested =
    '<INVSTMTMSGSRSV1><INVSTMTTRNRS><INVSTMTRS><CURDEF>CAD<INVACCTFROM><ACCTID>9</INVACCTFROM><INVTRANLIST><INVBANKTRAN><STMTTRN><DTPOSTED>20260101<TRNAMT>5<FITID>I</STMTTRN></INVBANKTRAN></INVTRANLIST></INVSTMTRS></INVSTMTTRNRS></INVSTMTMSGSRSV1>';
  const both = wrap('<STMTTRN><DTPOSTED>20260101<TRNAMT>1<FITID>A</STMTTRN>');
  const parsed = parseOfx(both.replace('</OFX>', `${invested}</OFX>`));
  expect(parsed).toMatchObject({ hasInvestments: true, rows: [{ externalId: 'A' }] });
  expect(() => parseOfx(`<OFX>${invested}</OFX>`)).toThrow('investments');
});

it('keeps rows it cannot read, and refuses files without a statement', () => {
  const { rows } = parseOfx(wrap('<STMTTRN><DTPOSTED>soon<TRNAMT>lots<FITID>A<NAME>X</STMTTRN>'));
  expect(rows).toMatchObject([{ date: null, amount: null, description: 'X' }]);
  expect(() => parseOfx('<OFX></OFX>')).toThrow('no transactions');
});

it('knows only one mark in an amount, before the cents', () => {
  const read = (...amounts: string[]) =>
    parseOfx(
      wrap(
        amounts
          .map((amount) => `<STMTTRN><DTPOSTED>20260101<TRNAMT>${amount}<FITID>A</STMTTRN>`)
          .join(''),
      ),
    );
  const amounts = (...some: string[]) => read(...some).rows.map(({ amount }) => amount);
  expect(amounts('-20,000', '-1,000', '+3.5', '.75', '12')).toEqual([-2000, -100, 350, 75, 1200]);
  // Each amount is read for itself, and what is no amount in cents is a question.
  const odd = read('-20.005', '1,234.56', '5,00', '(5.00)', '5 000', '-0.00');
  expect(odd.rows.map(({ amount }) => amount)).toEqual([null, null, 500, null, null, 0]);
  expect(odd.questions).toEqual([
    { about: 'rows', reason: 'unread', lines: [1, 2, 4, 5], rows: 4 },
  ]);
  const undated = wrap('<STMTTRN><DTPOSTED>soon<TRNAMT>-5.00<FITID>A</STMTTRN>');
  expect(parseOfx(undated).questions).toMatchObject([{ about: 'rows', lines: [1], rows: 1 }]);
});

it('reads the balance of a list whose last transaction is not closed', () => {
  const { rows, balances } = parseOfx(
    wrap(
      '<BANKTRANLIST><STMTTRN><DTPOSTED>20260101<TRNAMT>-5.00<FITID>A</BANKTRANLIST>' +
        '<LEDGERBAL><BALAMT>10,00<DTASOF>20260131</LEDGERBAL>',
    ),
  );
  expect([rows, balances]).toMatchObject([[{ amount: -500 }], [{ balance: 1000 }]]);
});

it('reads a balance with marks between its thousands', () => {
  const read = (amount: string) =>
    parseOfx(wrap(`<LEDGERBAL><BALAMT>${amount}<DTASOF>20260131</LEDGERBAL>`)).balances;
  for (const [amount, balance] of [
    ...[['1,234.56', 123_456] as const, ['-1.234,56', -123_456] as const],
    ...[['1,234,567', 123_456_700] as const, ['1.234.567,89', 123_456_789] as const],
    // One mark is before the cents, as in every other amount.
    ['20,000', 2000] as const,
  ]) {
    expect(read(amount), amount).toMatchObject([{ balance }]);
  }
  expect(read('1,23.4.5')).toEqual([]);
});

it('refuses a file that stops in the middle', () => {
  const whole = wrap('<STMTTRN><DTPOSTED>20260101<TRNAMT>-1234.56<FITID>A<NAME>X</STMTTRN>');
  for (const end of ['-12', '<NAME>X', '</STMTTRN>']) {
    const cut = whole.slice(0, whole.indexOf(end) + end.length);
    expect(() => parseOfx(cut), end).toThrow('stops in the middle');
  }
  expect(parseOfx(whole).rows).toHaveLength(1);
  // The end of the file does not make a statement whole.
  expect(() => parseOfx(whole.replace('</STMTRS>', ''))).toThrow('stops in the middle');
  // Between two accounts, everything that was opened is closed.
  const between = whole.slice(0, whole.indexOf('</OFX>'));
  expect(() => parseOfx(between)).toThrow('stops in the middle');
});

it('reads CDATA sections as text, whatever is in them', () => {
  const text = '<![CDATA[A & B <STMTTRN> &amp;]]>';
  const { rows } = parseOfx(
    wrap(`<STMTTRN><DTPOSTED>20260101<TRNAMT>-1<FITID>A<NAME>${text}<MEMO>M</STMTTRN>`),
  );
  expect(rows).toMatchObject([{ name: 'A & B <STMTTRN> &amp;', amount: -100 }]);
});

it('trusts the sign of an amount, and asks when the type says otherwise', () => {
  const row = (type: string, amount: string) =>
    `<STMTTRN><TRNTYPE>${type}<DTPOSTED>20260101<TRNAMT>${amount}<FITID>${type}${amount}</STMTTRN>`;
  const plain = [row('DEBIT', '-5'), row('CREDIT', '5'), row('POS', '5'), row('ATM', '-5')];
  expect(parseOfx(wrap(plain.join(''))).questions).toEqual([]);
  const odd = [...plain, row('DEBIT', '7'), row('directdep', '-8'), row('CHECK', '9')];
  const { questions, rows } = parseOfx(wrap(odd.join('')));
  const account = { accountKey: '1', currency: 'CAD' };
  expect(questions).toEqual([
    { about: 'sign', reason: 'contradicted', account, lines: [5, 6], rows: 3 },
  ]);
  expect(rows[4]?.amount).toBe(700);
  // A bank that turns every sign round is read with a mapping that does the same. The format says
  // otherwise, so the owner has to say it, for each account.
  const turned = wrap(row('DEBIT', '5') + row('CREDIT', '-5'));
  expect(parseOfx(turned).questions).toHaveLength(1);
  expect(parseOfx(turned, { negate: true })).toMatchObject({
    rows: [{ amount: -500 }, { amount: 500 }],
    questions: [{ about: 'sign', reason: 'unproven', account, lines: [1, 2], rows: 2 }],
  });
  const second = wrap(row('DEBIT', '-5'))
    .replace(/^.*<OFX>/s, '')
    .replace('<ACCTID>1', '<ACCTID>2');
  const two = parseOfx(turned.replace('</OFX>', second), { negate: true });
  expect(two.questions).toMatchObject([
    { reason: 'unproven', account },
    { reason: 'contradicted', account: { accountKey: '2' }, lines: [3], rows: 1 },
  ]);
});

it('keeps the signs "<" and ">" in a text', () => {
  const text = 'SHOES > BOOTS < 5 <3 >>';
  const { rows } = parseOfx(
    wrap(`<STMTTRN><DTPOSTED>20260101<TRNAMT>-1<FITID>A<NAME>${text}<MEMO>M</STMTTRN>`),
  );
  expect(rows).toMatchObject([{ name: text, description: `${text} M` }]);
});

it('knows the currency an amount is in', () => {
  const row = (currency: string) =>
    `<STMTTRN><DTPOSTED>20260101<TRNAMT>-10<FITID>A${currency}</STMTTRN>`;
  const inside = '<CURRATE>1.36<CURSYM>usd';
  const { rows } = parseOfx(
    wrap(
      row(`<CURRENCY>${inside}</CURRENCY>`) +
        row(`<ORIGCURRENCY>${inside}</ORIGCURRENCY>`) +
        row(''),
    ),
  );
  // Only the first says that the amount was not converted to the currency of the account.
  expect(rows.map(({ currency }) => currency)).toEqual(['USD', 'CAD', 'CAD']);
});

it('takes the balance of the ledger, not one from the list after it', () => {
  const { balances } = parseOfx(
    wrap(
      '<LEDGERBAL><BALAMT>10.00<DTASOF>20260131</LEDGERBAL>' +
        '<BALLIST><BAL><NAME>X<VALUE>5<DTASOF>20260215</BAL></BALLIST>',
    ),
  );
  expect(balances).toMatchObject([{ date: '2026-01-31', balance: 1000 }]);
});

it('survives hostile files quickly', () => {
  const texts = [
    `<OFX>${'<'.repeat(1_000_000)}`,
    `<OFX>${'<A'.repeat(500_000)}`,
    `<OFX>${'>'.repeat(1_000_000)}`,
    `<OFX>${'<A>'.repeat(300_000)}`,
    `<OFX><__proto__>x${'&'.repeat(500_000)}`,
    `<OFX>${'<![CDATA['.repeat(300_000)}`,
  ];
  withinTime(2000, () => {
    for (const text of texts) {
      expect(() => parseOfx(`${text}</OFX>`)).toThrow('no transactions');
    }
    expect(() => parseOfx(`<OFX>${'<STMTRS>'.repeat(200_000)}`)).toThrow('stops in the middle');
  });
  // Entities stay text: nothing is ever expanded or fetched.
  const entity = '<!DOCTYPE x [<!ENTITY a SYSTEM "file:///etc/hosts">]>';
  const { rows } = parseOfx(
    entity + wrap('<STMTTRN><DTPOSTED>20260101<TRNAMT>1<FITID>A<NAME>&a;&#x110000;</STMTTRN>'),
  );
  expect(rows[0]?.name).toBe('&a;&#x110000;');
});
