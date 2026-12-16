export const SIDEBAR_COOKIE_NAME = 'sidebar_state';
// Deviation from shadcn-svelte: one year instead of 7 days. The provider writes the
// cookie only on toggle, so a shorter max-age reopens a sidebar the user keeps collapsed.
export const SIDEBAR_COOKIE_MAX_AGE = 60 * 60 * 24 * 365;
export const SIDEBAR_WIDTH = '16rem';
export const SIDEBAR_WIDTH_MOBILE = '18rem';
export const SIDEBAR_WIDTH_ICON = '3rem';
export const SIDEBAR_OPEN_MS = 380;
export const SIDEBAR_CLOSE_MS = 320;
export const SIDEBAR_EASE = 'cubic-bezier(0.32, 0.72, 0, 1)';
export const SIDEBAR_KEYBOARD_SHORTCUT = 'b';
