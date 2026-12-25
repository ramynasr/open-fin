/**
 * How the router reads and writes the search params of every page: each value is text. By default
 * it takes a value for JSON first, which turns a search for "1.50" into 1.5 and drops "null".
 */
export const searchParams = {
  parseSearch: (search: string): Record<string, string> =>
    Object.fromEntries(new URLSearchParams(search)),

  stringifySearch(search: Record<string, unknown>): string {
    const params = new URLSearchParams();
    for (const [name, value] of Object.entries(search)) {
      if (value === undefined || value === null) continue;
      params.set(name, typeof value === 'object' ? JSON.stringify(value) : String(value));
    }
    return params.size > 0 ? `?${params}` : '';
  },
};

/** The texts a search param may have, or a check of the text. */
type Accepted = readonly string[] | ((text: string) => boolean);

/**
 * For a route's `validateSearch`: the search params a page has of its own, for example
 * `ownSearch({ paid: ['card', 'cash'] })`. A text that is not accepted gives `undefined`. A param
 * that was only left out would keep it, because the router lays what a route returns over what is
 * in the URL.
 */
export const ownSearch =
  <const Params extends Record<string, Accepted>>(params: Params) =>
  (search: Record<string, unknown>) =>
    Object.fromEntries(
      Object.entries(params).map(([name, accepted]) => {
        const text = search[name];
        const isAccepted =
          typeof text === 'string' &&
          (typeof accepted === 'function' ? accepted(text) : accepted.includes(text));
        return [name, isAccepted ? text : undefined];
      }),
    ) as { [Name in keyof Params]?: Params[Name] extends readonly (infer Text)[] ? Text : string };
