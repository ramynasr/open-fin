import {
  type ChangeEvent,
  type ComponentProps,
  createContext,
  type FocusEvent,
  type FormEvent,
  useContext,
  useEffect,
  useEffectEvent,
  useImperativeHandle,
  useRef,
  useState,
} from 'react';
import { useFormEdited } from './form-edited';

/**
 * Takes what is wrong with the text in a field, or null, to show it there. Set by `Field`. The
 * browser says it as well, but only for a moment and not to every screen reader.
 */
export const FieldRefusal = createContext<(hint: string | null) => void>(() => {});

/** The props of the text field that a component passes on. */
export type TypedFieldProps = Omit<ComponentProps<'input'>, 'value' | 'onChange' | 'type'>;

interface TypedValue<T> {
  value: T | null;
  onChange: (value: T | null) => void;
  format: (value: T) => string;
  /** Null when the text is not clearly a value. */
  parse: (text: string) => T | null;
  /** Names what `parse` depends on, such as a currency. Refused text is read again on a change. */
  rule?: string;
  /** What to tell someone whose text cannot be read. */
  hint: string;
  /** Told when a value from outside, or a reset, takes the place of what was typed. */
  onReplace?: (value: T | null) => void;
}

/**
 * For a field where a value such as an amount or a date is typed as text. The text stays as typed
 * until the field is left. While it cannot be read the value is null, and the browser refuses to
 * submit the form around it, so that a typing mistake is never saved as an empty field.
 *
 * The owner of the value may store it later, as a router does with search params. While the text is
 * being typed, a value that comes back is compared with what was sent, so that it does not replace
 * the text. After that the field shows every value it is given.
 *
 * A change from null to null cannot be seen here. To clear text that cannot be read, or a form with
 * `reset(values)`, give the field or the form another `key`.
 */
export function useTypedValue<T>(
  { value, onChange, format, parse, rule, hint, onReplace }: TypedValue<T>,
  { ref, onBlur, ...props }: TypedFieldProps,
) {
  const input = useRef<HTMLInputElement>(null);
  useImperativeHandle(ref, () => input.current as HTMLInputElement, []);

  const fresh = () => ({
    text: value === null ? '' : format(value),
    /** What the text stands for. */
    current: value,
    /** The value the owner gave last. */
    seen: value,
    /** Values the owner was told about and has not given back yet, oldest first. */
    sent: [] as (T | null)[],
    isTyping: false,
    /** Left, or sent with the form, so that it is no longer half typed. */
    isDone: false,
  });
  const [state, setState] = useState(fresh);

  function replace() {
    setState(fresh);
    onReplace?.(value);
  }

  if (value !== state.seen) {
    const answered = state.isTyping ? state.sent.indexOf(value) : -1;
    if (answered === -1 && value !== state.current) replace();
    else {
      // Without an answer to wait for, the owner and the field agree.
      const sent = answered === -1 ? [] : state.sent.slice(answered + 1);
      setState({ ...state, seen: value, sent });
    }
  }

  const onReset = useEffectEvent(replace);
  useEffect(() => {
    const form = input.current?.form;
    const listener = () => onReset();
    form?.addEventListener('reset', listener);
    return () => form?.removeEventListener('reset', listener);
  }, []);

  const isUnreadable = state.current === null && state.text !== '';
  useEffect(() => input.current?.setCustomValidity(isUnreadable ? hint : ''), [isUnreadable, hint]);

  const onEdit = useFormEdited();
  function send(next: T | null, text: string, isTyping: boolean) {
    onEdit();
    const sent = next === state.current ? state.sent : [...state.sent, next];
    // What is wrong was said about the text that was left. The next one is half typed again.
    const isDone = isTyping && isUnreadable && state.isDone;
    setState({ ...state, text, isTyping, isDone, current: next, sent });
    if (next !== state.current) onChange(next);
  }

  const tellField = useContext(FieldRefusal);
  const isRefused = isUnreadable && state.isDone;
  useEffect(() => {
    if (!isRefused) return;
    tellField(hint);
    return () => tellField(null);
  }, [tellField, isRefused, hint]);

  const readAgain = useEffectEvent(() => {
    const next = isUnreadable ? parse(state.text) : null;
    if (next !== null) send(next, state.isTyping ? state.text : format(next), state.isTyping);
  });
  // biome-ignore lint/correctness/useExhaustiveDependencies: the rule is what `parse` goes by
  useEffect(() => readAgain(), [rule]);

  return {
    /** What the field stands for now, which the owner may not have stored yet. */
    current: state.current,
    /** Changes the value other than by typing. */
    set: (next: T) => send(next, format(next), false),
    input: {
      ...props,
      ref: input,
      value: state.text,
      'aria-invalid': isRefused || (props['aria-invalid'] ?? false),
      onChange(event: ChangeEvent<HTMLInputElement>) {
        // Only spaces is nothing, also for `required`.
        const text = event.target.value.trim() && event.target.value;
        send(text ? parse(text) : null, text, true);
      },
      onBlur(event: FocusEvent<HTMLInputElement>) {
        const { current, text, sent } = state;
        setState({
          ...state,
          text: current === null ? text : format(current),
          sent: current === value ? [] : sent,
          isTyping: false,
          isDone: true,
        });
        onBlur?.(event);
      },
      /** The browser refuses to send the form, for example on Enter. */
      onInvalid(event: FormEvent<HTMLInputElement>) {
        setState({ ...state, isDone: true });
        props.onInvalid?.(event);
      },
    },
  };
}
