import { expect, it } from 'vitest';
import { bottomClearOf } from './messages';

const screen = 800;
const bar = (top: number, bottom: number) => ({ top, bottom });

it('keeps a message at the bottom while nothing is there', () => {
  expect(bottomClearOf([], 54, screen)).toBe(16);
  // Further up the page, or scrolled out of the window.
  expect(bottomClearOf([bar(300, 350), bar(900, 950), bar(-60, -10)], 54, screen)).toBe(16);
});

it('puts it above a bar it would cover, whatever is below that', () => {
  expect(bottomClearOf([bar(700, 800)], 54, screen)).toBe(108);
  // The foot of a table is below this one, and the bar would only be covered in part.
  expect(bottomClearOf([bar(640, 740)], 54, screen)).toBe(168);
  expect(bottomClearOf([bar(690, 731)], 54, screen)).toBe(118);
  expect(bottomClearOf([bar(690, 730)], 54, screen)).toBe(16);
});

it('goes above both of two bars, but not above one it fits under', () => {
  expect(bottomClearOf([bar(640, 690), bar(740, 800)], 54, screen)).toBe(168);
  expect(bottomClearOf([bar(500, 560), bar(740, 800)], 54, screen)).toBe(68);
});
