import { describe, it, expect, vi } from 'vitest';
import { installKeyboardContextMenu, isContextMenuKey } from './keyboardContextMenu';

describe('keyboard context menu', () => {
  it('recognises the Menu key and Shift+F10', () => {
    expect(isContextMenuKey({ key: 'ContextMenu', shiftKey: false })).toBe(true);
    expect(isContextMenuKey({ key: 'F10', shiftKey: true })).toBe(true);
    expect(isContextMenuKey({ key: 'F10', shiftKey: false })).toBe(false);
  });

  it('fires contextmenu on the focused element', () => {
    const uninstall = installKeyboardContextMenu();
    const btn = document.createElement('button');
    document.body.appendChild(btn);
    btn.focus();
    const onMenu = vi.fn();
    btn.addEventListener('contextmenu', onMenu);
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'F10', shiftKey: true }));
    expect(onMenu).toHaveBeenCalledOnce();
    uninstall();
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ContextMenu' }));
    expect(onMenu).toHaveBeenCalledOnce();
    btn.remove();
  });
});
