/**
 * Theme classes for portaled overlays (dialogs, sheets, menus): they render under <body>, outside the shell's
 * theme scope, so they read it from the document. Dark shells that use the member palette (member app, admin
 * console: `.theme-dark.member-shell`) also get `member-shell`, so overlays match the page's near-black cards.
 */
export function portalThemeClass(): string {
  if (typeof document === 'undefined') return 'theme-dark';
  if (document.documentElement.dataset.theme === 'light') return 'theme-light';
  return document.querySelector('.theme-dark.member-shell') ? 'theme-dark member-shell' : 'theme-dark';
}
