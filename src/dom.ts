export const $ = <T extends Element = HTMLElement>(id: string) => document.getElementById(id) as unknown as T;

type Child = Node | string | undefined | false;

/** Builds an element. Text always goes in as text, because feed data is written by strangers. */
export function el(tag: string, props: Record<string, unknown> = {}, ...children: Child[]): HTMLElement {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === false && !key.startsWith("aria-")) continue;
    if (key === "onclick") node.addEventListener("click", value as EventListener);
    else if (key === "class") node.className = String(value);
    else node.setAttribute(key, value === true && !key.startsWith("aria-") ? "" : String(value));
  }
  node.append(...children.filter((c): c is Node | string => c !== undefined && c !== false));
  return node;
}

export const button = (text: string, onclick: () => void, props: Record<string, unknown> = {}) => el("button", { type: "button", onclick, ...props }, text);

export function clock(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}
