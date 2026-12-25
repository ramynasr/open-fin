import { foldText } from './names.ts';

/*
 * Regular expressions that somebody typed, matched in time that only grows with the length of the
 * text. The `RegExp` of JavaScript tries one way after another, so that a short pattern such as
 * `(a+)+$` can keep it busy for years. Here all ways are followed at once: a step through the text
 * costs at most the square of the size of the pattern, which is limited, and says what it cost. What
 * cannot be matched like that, namely references back and looking around, is refused.
 */

const longestPattern = 120;
const mostRepeats = 50;
/** Of a pattern with its counted repeats written out, and of all that are looked for together. */
const largestPattern = 200;
const largestTogether = 600;
/** Characters of which is remembered what takes them. */
const mostCharacters = 2000;

/** Says in its message what is wrong, for whoever typed the pattern. */
export class PatternError extends Error {}

/**
 * Counts what looking through texts costs, in steps of one to four nanoseconds on a desktop computer.
 * The count is the same every time, which a clock would not be on a busy machine.
 */
export interface Work {
  done: number;
}

export interface TextPattern {
  /** Whether it is found anywhere in a text, which must come from `foldText`. */
  test: (text: string, work?: Work) => boolean;
}

type CharTest = (char: string) => boolean;
type Place = 'start' | 'end' | 'edge' | 'inside';
type Node =
  | { kind: 'char'; test: CharTest }
  | { kind: 'place'; place: Place }
  | { kind: 'all'; nodes: Node[] }
  | { kind: 'any'; nodes: Node[] }
  | { kind: 'repeat'; node: Node; min: number; max: number };

const isWord: CharTest = (char) => /[\p{L}\p{N}_]/u.test(char);
const charSets: Record<string, CharTest> = {
  d: (char) => /\d/.test(char),
  w: isWord,
  s: (char) => /\s/.test(char),
};
for (const [name, test] of Object.entries(charSets)) {
  charSets[name.toUpperCase()] = (char) => !test(char);
}

/** Reads a pattern, or throws a `PatternError`. Case and accents make no difference. */
export const readPattern = (source: string): TextPattern => readPatterns([source]);

/** Looks for any one of several patterns, in one go through the text. */
export function readPatterns(sources: string[]): TextPattern {
  const nodes = sources.map((source) => {
    if (source.length > longestPattern) {
      throw new PatternError(`Use at most ${longestPattern} characters`);
    }
    const node = parse(source);
    compile(node, largestPattern, 'This pattern is too large. Use fewer or smaller repeats');
    return node;
  });
  return matcherOf(
    compile(
      { kind: 'any', nodes },
      largestTogether,
      'These patterns are too large together. Use fewer of them, or smaller repeats',
    ),
  );
}

function parse(source: string): Node {
  const chars = [...source];
  let at = 0;
  const peek = () => chars[at];
  const take = (char: string) => peek() === char && !!++at;

  function parseAny(): Node {
    const nodes = [parseAll()];
    while (take('|')) nodes.push(parseAll());
    return nodes.length === 1 ? (nodes[0] as Node) : { kind: 'any', nodes };
  }

  function parseAll(): Node {
    const nodes: Node[] = [];
    while (at < chars.length && peek() !== '|' && peek() !== ')') nodes.push(parseRepeat());
    return { kind: 'all', nodes };
  }

  function parseRepeat(): Node {
    const node = parseOne();
    const range = parseCount();
    if (!range) return node;
    // Whether it takes as few as it can only matters for what is found, not for whether it is.
    take('?');
    if (['*', '+', '?', '{'].includes(peek() ?? '')) {
      throw new PatternError('Two repeats follow each other. Put the first in ( )');
    }
    if (node.kind === 'place') throw new PatternError('A place such as ^ or \\b cannot repeat');
    return { kind: 'repeat', node, ...range };
  }

  function parseCount(): { min: number; max: number } | undefined {
    if (take('*')) return { min: 0, max: Number.POSITIVE_INFINITY };
    if (take('+')) return { min: 1, max: Number.POSITIVE_INFINITY };
    if (take('?')) return { min: 0, max: 1 };
    if (peek() !== '{') return undefined;
    const [all, from, comma, to] =
      /^\{(\d{1,4})(,?)(\d{0,4})\}/.exec(chars.slice(at, at + 12).join('')) ?? [];
    if (!all) throw new PatternError('Write \\{ for a brace, or give a number, as in {2}');
    at += all.length;
    const min = Number(from);
    const max = to ? Number(to) : comma ? Number.POSITIVE_INFINITY : min;
    if (min > max) throw new PatternError(`${all} ends before it starts`);
    if (Math.max(min, max === Number.POSITIVE_INFINITY ? 0 : max) > mostRepeats) {
      throw new PatternError(`Repeat something at most ${mostRepeats} times`);
    }
    return { min, max };
  }

  function parseOne(): Node {
    const char = chars[at++] as string;
    switch (char) {
      case '(': {
        if (take('?') && !take(':')) {
          throw new PatternError('Of the groups that start with (? only (?: ) can be used');
        }
        const node = parseAny();
        if (!take(')')) throw new PatternError('A ( is never closed');
        return node;
      }
      case '[':
        return { kind: 'char', test: parseSet() };
      case '.':
        return { kind: 'char', test: () => true };
      case '^':
        return { kind: 'place', place: 'start' };
      case '$':
        return { kind: 'place', place: 'end' };
      case '*':
      case '+':
      case '?':
      case '{':
        throw new PatternError(`There is nothing before ${char} to repeat. Write \\${char} for it`);
      case '\\':
        return parseEscape();
      default:
        return literal(char);
    }
  }

  function parseEscape(): Node {
    const char = chars[at++];
    if (char === undefined) throw new PatternError('Write \\\\ for a backslash at the end');
    if (char === 'b') return { kind: 'place', place: 'edge' };
    if (char === 'B') return { kind: 'place', place: 'inside' };
    const test = charSets[char];
    return test ? { kind: 'char', test } : literal(escaped(char));
  }

  /** The rest of `[…]`. */
  function parseSet(): CharTest {
    const isNegated = take('^');
    const tests: CharTest[] = [];
    while (!take(']')) {
      const from = parseSetItem();
      if (typeof from === 'function') {
        tests.push(from);
        continue;
      }
      if (peek() !== '-' || chars[at + 1] === ']' || at + 1 >= chars.length) {
        const folded = inSet(from);
        tests.push((char) => char === folded);
        continue;
      }
      at++;
      const to = parseSetItem();
      if (typeof to === 'function') throw new PatternError('A range needs a character at each end');
      for (const end of [from, to]) {
        // The text has neither accents nor letters that are put together from others.
        if (foldText(end) !== end.toLowerCase()) {
          throw new PatternError(
            `${from}-${to} would not find these letters. Use \\w, or ends without accents`,
          );
        }
      }
      const [low, high] = [codeOf(from), codeOf(to)];
      if (low > high) throw new PatternError(`${from}-${to} ends before it starts`);
      const isWithin = (char: string) => codeOf(char) >= low && codeOf(char) <= high;
      // The text is in small letters, and A-Z means those too.
      tests.push((char) => isWithin(char) || isWithin(char.toUpperCase()));
    }
    return (char) => tests.some((test) => test(char)) !== isNegated;
  }

  function parseSetItem(): string | CharTest {
    const char = chars[at++];
    if (char === undefined) throw new PatternError('A [ is never closed');
    if (char !== '\\') return char;
    const next = chars[at++];
    if (next === undefined) throw new PatternError('A [ is never closed');
    return charSets[next] ?? escaped(next);
  }

  const whole = parseAny();
  if (at < chars.length) throw new PatternError('A ) has no ( before it');
  return whole;
}

const codeOf = (char: string) => char.codePointAt(0) ?? 0;

/** Marks stand for themselves after a backslash. A letter or digit would mean something else. */
function escaped(char: string): string {
  if (/\d/.test(char)) throw new PatternError('Referring back to a group is not possible');
  if (/\p{L}/u.test(char)) throw new PatternError(`\\${char} has no meaning here`);
  return char;
}

/** Folding can make one character several, or none when it is only an accent. */
function literal(char: string): Node {
  const nodes = [...foldText(char)].map(
    (own): Node => ({ kind: 'char', test: (other) => other === own }),
  );
  return nodes.length === 1 ? (nodes[0] as Node) : { kind: 'all', nodes };
}

/** A character as it is in the text, where a set must find it as one. */
function inSet(char: string): string {
  const folded = foldText(char);
  if ([...folded].length === 1) return folded;
  throw new PatternError(`${char} cannot be in [ ]. Write (${char}|…) instead`);
}

/** `to` are the numbers of the instructions that can follow. */
type Instruction =
  | { kind: 'char'; test: CharTest; to: number[] }
  | { kind: 'place'; place: Place; to: number[] }
  | { kind: 'go'; to: number[] }
  | { kind: 'found'; to: number[] };

/** Starts at instruction 0. Fails with `complaint` when it would be larger than `largest`. */
function compile(root: Node, largest: number, complaint: string): Instruction[] {
  const program: Instruction[] = [];
  const add = (instruction: Instruction) => {
    if (program.length >= largest) throw new PatternError(complaint);
    return program.push(instruction) - 1;
  };
  const next = () => program.length;

  function write(node: Node) {
    switch (node.kind) {
      case 'char':
        add({ kind: 'char', test: node.test, to: [next() + 1] });
        break;
      case 'place':
        add({ kind: 'place', place: node.place, to: [next() + 1] });
        break;
      case 'all':
        // Even an empty group takes an instruction, or repeats of it would cost time unnoticed.
        add({ kind: 'go', to: [next() + 1] });
        node.nodes.forEach(write);
        break;
      case 'any': {
        const fork = program[add({ kind: 'go', to: [] })] as Instruction;
        const ends = node.nodes.map((option) => {
          fork.to.push(next());
          write(option);
          return program[add({ kind: 'go', to: [] })] as Instruction;
        });
        for (const end of ends) end.to = [next()];
        break;
      }
      case 'repeat': {
        for (let count = 0; count < node.min; count++) write(node.node);
        const skips: Instruction[] = [];
        const isEndless = node.max === Number.POSITIVE_INFINITY;
        for (let count = node.min; count < (isEndless ? node.min + 1 : node.max); count++) {
          const start = add({ kind: 'go', to: [next() + 1] });
          skips.push(program[start] as Instruction);
          write(node.node);
          if (isEndless) add({ kind: 'go', to: [start] });
        }
        for (const skip of skips) skip.to.push(next());
      }
    }
  }

  write(root);
  add({ kind: 'found', to: [] });
  return program;
}

/** What the text before a place ends with, and what comes after it. */
const kinds = { edge: 0, word: 1, other: 2 };

/**
 * Follows all ways through the program at once. Only instructions that take a character have a place
 * in the sets below, which hold 32 of them in each number, and the last place stands for `found`.
 */
function matcherOf(program: Instruction[]): TextPattern {
  const takers = program.flatMap(({ kind }, index) => (kind === 'char' ? [index] : []));
  const placeOf = new Map(takers.map((index, place) => [index, place]));
  const found = takers.length;
  const width = (found >>> 5) + 1;
  const [foundWord, foundBit] = [found >>> 5, 1 << (found & 31)];
  const hasPlaces = program.some(({ kind }) => kind === 'place');

  /**
   * For each surrounding, what can come next after each taker, and in the last row after nothing. A
   * row is only worked out once it is needed.
   */
  const ways: { rows: Int32Array; isReady: Uint8Array }[] = [];
  const waysAt = (before: number, after: number) => {
    const index = hasPlaces ? before * 3 + after : 0;
    ways[index] ??= {
      rows: new Int32Array((found + 1) * width),
      isReady: new Uint8Array(found + 1),
    };
    return ways[index];
  };

  function workOut(rows: Int32Array, row: number, before: number, after: number) {
    const isEdge = (before === kinds.word) !== (after === kinds.word);
    const holds: Record<Place, boolean> = {
      start: before === kinds.edge,
      end: after === kinds.edge,
      edge: isEdge,
      inside: !isEdge,
    };
    const seen = new Uint8Array(program.length);
    const open = row === found ? [0] : [...(program[takers[row] as number] as Instruction).to];
    const put = (place: number) => {
      const at = row * width + (place >>> 5);
      rows[at] = (rows[at] as number) | (1 << (place & 31));
    };
    for (let index = open.pop(); index !== undefined; index = open.pop()) {
      if (seen[index]) continue;
      seen[index] = 1;
      const instruction = program[index] as Instruction;
      if (instruction.kind === 'found') put(found);
      else if (instruction.kind === 'char') put(placeOf.get(index) as number);
      else if (instruction.kind === 'go' || holds[instruction.place]) open.push(...instruction.to);
    }
  }

  /** What can come first. Without places that is the same everywhere. */
  const { rows: firstRows } = waysAt(kinds.edge, kinds.edge);
  if (!hasPlaces) workOut(firstRows, found, kinds.edge, kinds.edge);
  const first = firstRows.subarray(found * width);
  const canSkip = !hasPlaces && ((first[foundWord] as number) & foundBit) === 0;

  /** `isIdle`: where nothing has begun yet, nothing begins with this character either. */
  const characters = new Map<string, { takenBy: Int32Array; kind: number; isIdle: boolean }>();
  function look(char: string, work: Work) {
    if (characters.size >= mostCharacters) characters.clear();
    const takenBy = new Int32Array(width);
    takers.forEach((index, place) => {
      if (!(program[index] as Extract<Instruction, { kind: 'char' }>).test(char)) return;
      takenBy[place >>> 5] = (takenBy[place >>> 5] as number) | (1 << (place & 31));
    });
    work.done += 50 * found;
    const isIdle = canSkip && takenBy.every((bits, word) => (bits & (first[word] as number)) === 0);
    const character = { takenBy, kind: isWord(char) ? kinds.word : kinds.other, isIdle };
    characters.set(char, character);
    return character;
  }

  const taken = new Int32Array(width);
  const next = new Int32Array(width);

  /** Fills `next` with what can come after `taken`. True when the pattern is found by then. */
  function advance(before: number, after: number, work: Work): boolean {
    const { rows, isReady } = waysAt(before, after);
    const add = (row: number) => {
      if (!isReady[row]) {
        workOut(rows, row, before, after);
        isReady[row] = 1;
        work.done += 10 * program.length;
      }
      const start = row * width;
      for (let word = 0; word < width; word++) {
        next[word] = (next[word] as number) | (rows[start + word] as number);
      }
      work.done += 4 + width;
    };
    next.fill(0);
    add(found);
    for (let word = 0; word < width; word++) {
      for (let bits = taken[word] as number; bits !== 0; bits &= bits - 1) {
        add(word * 32 + 31 - Math.clz32(bits & -bits));
      }
    }
    return ((next[foundWord] as number) & foundBit) !== 0;
  }

  return {
    test(text, work = { done: 0 }) {
      taken.fill(0);
      let before = kinds.edge;
      let hasBegun = false;
      for (const char of text) {
        const { takenBy, kind, isIdle } = characters.get(char) ?? look(char, work);
        work.done += 4;
        if (isIdle && !hasBegun) continue;
        if (advance(before, kind, work)) return true;
        hasBegun = false;
        for (let word = 0; word < width; word++) {
          taken[word] = (next[word] as number) & (takenBy[word] as number);
          if (taken[word] !== 0) hasBegun = true;
        }
        before = kind;
        work.done += 6 + width;
      }
      return advance(before, kinds.edge, work);
    },
  };
}
