/** Ends the opening screen (public/index.html) once the first real screen is ready (D-203). */
export function splashDone(): void {
  (window as unknown as { __czSplashDone?: () => void }).__czSplashDone?.();
}
