export type ThemeMode = 'dark' | 'light'

export const THEME_STORAGE_KEY = 'vueuse-color-scheme'

export function resolveThemeMode(prefersDark: boolean, stored: string | null | undefined): ThemeMode {
  if (stored === 'dark')
    return 'dark'
  if (stored === 'light')
    return 'light'
  return prefersDark ? 'dark' : 'light'
}
