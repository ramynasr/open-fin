/**
 * How the router reads and writes the search params of every page: each value is text. By default
 * it takes a value for JSON first, which turns a search for "1.50" into 1.5 and drops "null". A
 * route that needs a number reads it from the text in its `validateSearch`.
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
