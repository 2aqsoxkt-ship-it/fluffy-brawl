/** Keep guest choices for this page when embedded browsers block writes. */
const temporary = new Map<string, string>();

export const browserStorage = {
  getItem(key: string): string | null {
    if (temporary.has(key)) return temporary.get(key)!;
    try { return globalThis.localStorage.getItem(key); }
    catch { return null; }
  },
  setItem(key: string, value: string) {
    try {
      globalThis.localStorage.setItem(key, value);
      temporary.delete(key);
    } catch { temporary.set(key, value); }
  },
};
