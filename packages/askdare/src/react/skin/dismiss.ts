/**
 * Hides the full dates that show over the thread, on Escape: they cover what is above them, so
 * a reader must be able to hide them without moving the pointer or the focus (WCAG 1.4.13).
 * `times` selects the elements whose full date shows on hover and focus. A hidden one has
 * `data-dismissed` until the pointer and the focus have left it, so it can show again.
 * Returns whether one was hidden, so the same key does nothing else.
 */
export function dismissFullTimes(root: ParentNode | null, times: string): boolean {
  const shown =
    root?.querySelectorAll<HTMLElement>(`${times}:is(:hover, :focus):not([data-dismissed])`) ?? [];
  for (const time of shown) {
    time.setAttribute('data-dismissed', '');
    const left = (): void => {
      if (time.matches(':is(:hover, :focus)')) return;
      time.removeAttribute('data-dismissed');
      time.removeEventListener('pointerleave', left);
      time.removeEventListener('blur', left);
    };
    time.addEventListener('pointerleave', left);
    time.addEventListener('blur', left);
  }
  return shown.length > 0;
}
