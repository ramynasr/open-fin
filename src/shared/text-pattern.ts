import { foldText } from './names.ts';

/*
 * Regular expressions that somebody typed, matched in time that only grows with the length of the
 * text. The `RegExp` of JavaScript tries one way after another, so that a short pattern such as
 * `(a+)+$` can keep it busy for years. Here all ways are followed at once: a step through the text
 * costs at most the size of the pattern, which is limited. What cannot be matched like that, namely
 * references back and looking around, is refused.
 */

const longestPattern = 120;
const mostRepeats = 50;
/** Of the pattern with its counted repeats written out. */
const mostInstructions = 200;
/** What is remembered between texts, before it is forgotten and worked out again. */
const mostStates = 1000;
const mostSteps = 20_000;

/** Says in its message what is wrong, for whoever typed the pattern. */
export class PatternError extends Error {}

export interface TextPattern {
  /** Whether it is found anywhere in a text, which must come from `foldText`. */
  test: (text: string) => boolean;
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
export function readPattern(source: string): TextPattern {
  if (source.length > longestPattern) {
    throw new PatternError(`Use at most ${longestPattern} characters`);
  }
  return matcherOf(compile(parse(source)));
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
        const folded = foldText(from);
        tests.push((char) => char === folded);
        continue;
      }
      at++;
      const to = parseSetItem();
      if (typeof to === 'function') throw new PatternError('A range needs a character at each end');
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
const literal = (char: string): Node => ({
  kind: 'all',
  nodes: [...foldText(char)].map((own) => ({ kind: 'char', test: (other) => other === own })),
});

/** `to` are the numbers of the instructions that can follow. */
type Instruction =
  | { kind: 'char'; test: CharTest; to: number[] }
  | { kind: 'place'; place: Place; to: number[] }
  | { kind: 'go'; to: number[] }
  | { kind: 'found'; to: number[] };

/** Starts at instruction 0. */
function compile(root: Node): Instruction[] {
  const program: Instruction[] = [];
  const add = (instruction: Instruction) => {
    if (program.length >= mostInstructions) {
      throw new PatternError('This pattern is too large. Use fewer or smaller repeats');
    }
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

/** Where all ways through the pattern are after some text. */
interface State {
  /** The instructions to go on with, besides starting anew at 0. */
  at: number[];
  /** What the text before ends with. */
  before: 'nothing' | 'word' | 'other';
  /** Null when the pattern is found by then. */
  after: Map<string, State | null>;
  foundAtEnd?: boolean;
}

function matcherOf(program: Instruction[]): TextPattern {
  let states = new Map<string, State>();
  let steps = 0;

  const stateFor = (at: number[], before: State['before']): State => {
    const key = before + String.fromCharCode(...at);
    const known = states.get(key);
    if (known) return known;
    const state: State = { at, before, after: new Map() };
    states.set(key, state);
    return state;
  };

  // Used again for every step, which is several times faster than new ones.
  const open: number[] = [];
  const taking: number[] = [];
  const seen = new Uint8Array(program.length);
  const isNext = new Uint8Array(program.length);

  /** Puts the instructions that take a character next in `taking`. True when it is found already. */
  function expand({ at, before }: State, next: string | undefined): boolean {
    const isEdge = (before === 'word') !== (next !== undefined && isWord(next));
    const holds: Record<Place, boolean> = {
      start: before === 'nothing',
      end: next === undefined,
      edge: isEdge,
      inside: !isEdge,
    };
    seen.fill(0);
    taking.length = 0;
    open.length = 0;
    open.push(0, ...at);
    for (let index = open.pop(); index !== undefined; index = open.pop()) {
      if (seen[index]) continue;
      seen[index] = 1;
      const instruction = program[index] as Instruction;
      if (instruction.kind === 'found') return true;
      if (instruction.kind === 'char') taking.push(index);
      else if (instruction.kind === 'go' || holds[instruction.place]) {
        for (const to of instruction.to) open.push(to);
      }
    }
    return false;
  }

  function step(state: State, char: string): State | null {
    const known = state.after.get(char);
    if (known !== undefined) return known;
    if (++steps > mostSteps || states.size > mostStates) {
      states = new Map();
      steps = 0;
      state.after = new Map();
    }
    let next: State | null = null;
    if (!expand(state, char)) {
      isNext.fill(0);
      for (const index of taking) {
        const { test, to } = program[index] as Extract<Instruction, { kind: 'char' }>;
        if (test(char)) for (const other of to) isNext[other] = 1;
      }
      const at: number[] = [];
      for (let index = 0; index < isNext.length; index++) if (isNext[index]) at.push(index);
      next = stateFor(at, isWord(char) ? 'word' : 'other');
    }
    state.after.set(char, next);
    return next;
  }

  return {
    test(text) {
      let state = stateFor([], 'nothing');
      for (const char of text) {
        const next = step(state, char);
        if (!next) return true;
        state = next;
      }
      state.foundAtEnd ??= expand(state, undefined);
      return state.foundAtEnd;
    },
  };
}
