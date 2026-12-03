import { MediaQuery } from 'svelte/reactivity';

/** The visitor asked for no animation. False on the server, where there is no media query. */
export const reducedMotion = new MediaQuery('prefers-reduced-motion: reduce');
