import { createContext, useContext } from 'react';

export type ThemeMode = 'auto' | 'light' | 'dark';

export interface ThemeContextValue {
  theme: ThemeMode;
  resolvedTheme: 'light' | 'dark';
  toggleTheme: () => void;
  setTheme: (next: ThemeMode) => void;
}

export const THEME_STORAGE_KEY = 'leetkob-theme';

export const ThemeContext = createContext<ThemeContextValue>({
  theme: 'auto',
  resolvedTheme: 'light',
  toggleTheme: () => undefined,
  setTheme: () => undefined,
});

export function useTheme(): ThemeContextValue {
  return useContext(ThemeContext);
}
