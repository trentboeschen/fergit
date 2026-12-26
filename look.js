'use strict';
/* Light or dark, and motion. Runs before the first paint, so a forced look never flashes the other one.
   The choices are kept in localStorage, on this device only. '' means follow the device.
   What applies right now is on <html> as the classes 'dark' and 'still', which app.css and app.js go by. */
const look = {
  mode: '',     // '', 'light' or 'dark'
  motion: '',   // '', 'on' or 'off'
  dark: matchMedia('(prefers-color-scheme: dark)'),
  calm: matchMedia('(prefers-reduced-motion: reduce)'),
  still: false,
  read() {
    try { look.mode = localStorage.getItem('look-mode') || ''; look.motion = localStorage.getItem('look-motion') || ''; } catch { /* storage is blocked */ }
    look.apply();
  },
  set(what, to) {
    look[what] = to; look.apply();
    try { if (to) localStorage.setItem('look-' + what, to); else localStorage.removeItem('look-' + what); } catch { /* it still holds until the app closes */ }
  },
  apply() {
    const dark = look.mode ? look.mode === 'dark' : look.dark.matches, root = document.documentElement;
    look.still = look.motion ? look.motion === 'off' : look.calm.matches;
    root.classList.toggle('dark', dark); root.classList.toggle('still', look.still);
    document.querySelector('meta[name=theme-color]').content = dark ? '#0E1715' : '#F3F6F5';
  },
};
look.read();
look.dark.addEventListener('change', look.apply);
look.calm.addEventListener('change', look.apply);
