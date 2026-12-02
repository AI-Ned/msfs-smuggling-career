/**
 * Small DOM helpers shared by the tablet app and the browser harness. Text is
 * always set with textContent, never innerHTML: airport, aircraft and
 * callsign strings come from data.
 */

export function el(tag: string, text: string | null = null, className: string | null = null): HTMLElement {
  const e = document.createElement(tag);
  if (text !== null) e.textContent = text;
  if (className !== null) e.className = className;
  return e;
}

export function clear(container: HTMLElement): void {
  while (container.firstChild) container.removeChild(container.firstChild);
}
