export function stored<T>(key: string, fallback: T, parse?: (text: string) => T): T {
  try {
    const text = localStorage.getItem(key);
    if (text === null) {
      return fallback;
    }
    return parse ? parse(text) : (text as T);
  } catch {
    return fallback;
  }
}

export function remember(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* the choice just isn't remembered */
  }
}
