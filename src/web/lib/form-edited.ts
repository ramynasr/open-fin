import { createContext, useContext } from 'react';

/** Tells the form around a control that its value changed. Set by `FormDialog`. */
export const FormEdited = createContext<() => void>(() => {});

/**
 * For a control that has no `change` event of its own, such as a list to choose from. A text field, a
 * checkbox or a radio button needs none of this.
 */
export const useFormEdited = () => useContext(FormEdited);
