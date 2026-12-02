export interface MenuItem {
  label: string;
  action: () => unknown;
  disabled?: boolean;
}

let open: HTMLElement | null = null;

function close(): void {
  open?.remove();
  open = null;
}

/** A small popup menu at a screen position; `null` items are separators. */
export function showContextMenu(x: number, y: number, items: (MenuItem | null)[]): void {
  close();
  const menu = document.createElement('div');
  menu.className = 'context-menu';
  for (const item of items) {
    if (!item) {
      menu.appendChild(document.createElement('hr'));
      continue;
    }
    const b = document.createElement('button');
    b.textContent = item.label;
    b.disabled = !!item.disabled;
    b.addEventListener('click', () => {
      close();
      item.action();
    });
    menu.appendChild(b);
  }
  document.body.appendChild(menu);
  const r = menu.getBoundingClientRect();
  menu.style.left = `${Math.min(x, window.innerWidth - r.width - 4)}px`;
  menu.style.top = `${Math.min(y, window.innerHeight - r.height - 4)}px`;
  open = menu;
  setTimeout(() => {
    window.addEventListener('pointerdown', (e) => !menu.contains(e.target as Node) && close(), { once: true });
    window.addEventListener('keydown', (e) => e.key === 'Escape' && close(), { once: true });
  });
}
