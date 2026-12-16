import { gutter, GutterMarker, type EditorView } from '@codemirror/view';
import type { Extension } from '@codemirror/state';

class NumberMarker extends GutterMarker {
  constructor(readonly label: string) {
    super();
  }
  eq(other: NumberMarker): boolean {
    return other.label === this.label;
  }
  toDOM(): Node {
    return document.createTextNode(this.label);
  }
}

/** Number shown for a line: its absolute number on the cursor line, else its distance from it. */
export function relativeLineLabel(line: number, cursorLine: number): string {
  return line === cursorLine ? String(line) : String(Math.abs(line - cursorLine));
}

function widestLabel(view: EditorView): NumberMarker {
  return new NumberMarker(String(view.state.doc.lines));
}

/**
 * Vim-style relative line numbers: the cursor line shows its real number and
 * every other line shows how far it is from the cursor. Uses the cm-lineNumbers
 * class so the normal line-number styling applies.
 */
export function relativeLineNumbers(): Extension {
  return gutter({
    class: 'cm-lineNumbers',
    lineMarker(view, line) {
      const cursorLine = view.state.doc.lineAt(view.state.selection.main.head).number;
      const lineNo = view.state.doc.lineAt(line.from).number;
      return new NumberMarker(relativeLineLabel(lineNo, cursorLine));
    },
    lineMarkerChange: (update) => update.selectionSet,
    initialSpacer: widestLabel,
    updateSpacer: (_spacer, update) => widestLabel(update.view),
  });
}
