import {
  type ChangeEvent,
  type ComponentProps,
  type FocusEvent,
  useEffect,
  useEffectEvent,
  useImperativeHandle,
  useRef,
  useState,
} from 'react';

/** The props of the text field that a component passes on. */
export type TypedFieldProps = Omit<ComponentProps<'input'>, 'value' | 'onChange' | 'type'>;

interface TypedValue<T> {
  value: T | null;
  onChange: (value: T | null) => void;
  format: (value: T) => string;
  /** Null when the text is not clearly a value. */
  parse: (text: string) => T | null;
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
 * The owner of the value may store it later, as a router does with search params. What comes back
 * is compared with what was sent, so that it does not replace text that is still being typed.
 */
export function useTypedValue<T>(
  { value, onChange, format, parse, hint, onReplace }: TypedValue<T>,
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
    ref,
    wasLeft: false,
  });
  const [state, setState] = useState(fresh);

  function replace() {
    setState(fresh);
    onReplace?.(value);
  }

  if (value !== state.seen) {
    const answered = state.sent.indexOf(value);
    if (answered === -1) replace();
    else setState({ ...state, ref, seen: value, sent: state.sent.slice(answered + 1) });
  } else if (ref !== state.ref) {
    // A reset from null to null is only visible in the `ref` that react-hook-form's Controller
    // gives: a new one after each reset. It always comes with a name, unlike an inline function.
    if (typeof ref === 'function' && props.name && state.current === null) replace();
    else setState({ ...state, ref });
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

  function send(next: T | null, text: string) {
    if (next === state.current) return setState({ ...state, text });
    setState({ ...state, text, current: next, sent: [...state.sent, next] });
    onChange(next);
  }

  return {
    /** What the field stands for now, which the owner may not have stored yet. */
    current: state.current,
    /** Changes the value other than by typing. */
    set: (next: T) => send(next, format(next)),
    input: {
      ...props,
      ref: input,
      value: state.text,
      'aria-invalid': (isUnreadable && state.wasLeft) || (props['aria-invalid'] ?? false),
      onChange(event: ChangeEvent<HTMLInputElement>) {
        // Only spaces is nothing, also for `required`.
        const text = event.target.value.trim() && event.target.value;
        send(text ? parse(text) : null, text);
      },
      onBlur(event: FocusEvent<HTMLInputElement>) {
        const { current, text, sent } = state;
        setState({
          ...state,
          text: current === null ? text : format(current),
          sent: current === value ? [] : sent,
          wasLeft: true,
        });
        onBlur?.(event);
      },
    },
  };
}
