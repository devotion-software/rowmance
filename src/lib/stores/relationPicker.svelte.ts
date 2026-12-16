/**
 * Asks which relation to follow when a cell links to more than one place.
 * `pickRelationTarget` resolves straight away for zero or one target, otherwise
 * opens a menu (RelationTargetMenu, mounted once in AppShell) at the pointer.
 */
import type { RelationTarget } from '$lib/utils/relationTargets';

interface PickerState {
  x: number;
  y: number;
  targets: RelationTarget[];
  resolve: (_t: RelationTarget | null) => void;
}

let state = $state<PickerState | null>(null);
let lastPointer = { x: 0, y: 0, t: 0 };

if (typeof window !== 'undefined') {
  window.addEventListener(
    'mousedown',
    (e) => {
      lastPointer = { x: e.clientX, y: e.clientY, t: Date.now() };
    },
    true,
  );
}

/** Where to open the menu: the click that triggered it, else the focused element. */
function anchor(): { x: number; y: number } {
  if (Date.now() - lastPointer.t < 1000) return { x: lastPointer.x, y: lastPointer.y };
  const el = document.activeElement as HTMLElement | null;
  const rect = el?.getBoundingClientRect();
  if (rect && rect.width > 0) return { x: rect.left, y: rect.bottom };
  return { x: window.innerWidth / 2, y: window.innerHeight / 3 };
}

export function pickRelationTarget(targets: RelationTarget[]): Promise<RelationTarget | null> {
  if (targets.length <= 1) return Promise.resolve(targets[0] ?? null);
  state?.resolve(null);
  const { x, y } = anchor();
  return new Promise((resolve) => {
    state = { x, y, targets, resolve };
  });
}

export function useRelationPicker() {
  return {
    get state() {
      return state;
    },
    choose(target: RelationTarget | null) {
      const s = state;
      state = null;
      s?.resolve(target);
    },
  };
}
