/**
 * Other devices' carets in Obsidian's editor (CodeMirror 6): a thin coloured bar with the device's
 * name above it, kept in place as the text changes, and this device's caret reported as it moves.
 *
 * Every editor gets the extension; the plugin finds the editors showing a note through `editors`
 * and sends them the note's cursors with `showCursors`.
 */
import { StateEffect, StateField, type Extension } from '@codemirror/state';
import { Decoration, EditorView, ViewPlugin, WidgetType, type DecorationSet, type ViewUpdate } from '@codemirror/view';
import { editorInfoField } from 'obsidian';
import type { RemoteCursor } from './presence';

const setCursors = StateEffect.define<RemoteCursor[]>();

class CaretWidget extends WidgetType {
	constructor(private readonly cursor: RemoteCursor) { super(); }

	eq(other: CaretWidget): boolean {
		return other.cursor.peer === this.cursor.peer && other.cursor.name === this.cursor.name && other.cursor.color === this.cursor.color;
	}

	toDOM(): HTMLElement {
		const caret = document.createElement('span');
		caret.className = 'otso-cursor';
		caret.style.setProperty('--otso-cursor-color', this.cursor.color);
		caret.setAttribute('aria-label', `${this.cursor.name} is here`);
		const label = caret.appendChild(document.createElement('span'));
		label.className = 'otso-cursor-name';
		label.textContent = this.cursor.name;
		return caret;
	}

	ignoreEvent(): boolean { return true; }
}

function decorations(cursors: RemoteCursor[], length: number): DecorationSet {
	const ranges = [...cursors]
		.map(cursor => ({ cursor, at: Math.min(Math.max(cursor.offset, 0), length) }))
		.sort((a, b) => a.at - b.at)
		.map(({ cursor, at }) => Decoration.widget({ widget: new CaretWidget(cursor), side: 1 }).range(at));
	return Decoration.set(ranges, true);
}

/** The carets in one editor. Typing here moves them along with the text until new ones arrive. */
const cursorField = StateField.define<DecorationSet>({
	create: () => Decoration.none,
	update(value, transaction) {
		let next = value.map(transaction.changes);
		for (const effect of transaction.effects) if (effect.is(setCursors)) next = decorations(effect.value, transaction.state.doc.length);
		return next;
	},
	provide: field => EditorView.decorations.from(field)
});

/** The note an editor shows, if any. */
export function editorPath(view: EditorView): string | undefined {
	return view.state.field(editorInfoField, false)?.file?.path;
}

/**
 * The editor extension. `editors` collects every open editor, and `caretMoved` hears this
 * device's caret (the main selection's head) whenever the person moves it, typing included.
 */
export function cursorExtension(editors: Set<EditorView>, caretMoved: (path: string, offset: number) => void): Extension {
	const tracker = ViewPlugin.fromClass(class {
		constructor(readonly view: EditorView) { editors.add(view); }
		update(update: ViewUpdate) {
			// Only the person moves the selection; text written in from another device just maps it.
			if (!update.selectionSet) return;
			const path = editorPath(update.view);
			if (path) caretMoved(path, update.state.selection.main.head);
		}
		destroy() { editors.delete(this.view); }
	});
	return [cursorField, tracker];
}

/** Shows `cursors` in every editor open on `path`. */
export function showCursors(editors: Set<EditorView>, path: string, cursors: RemoteCursor[]): void {
	for (const view of editors) {
		if (editorPath(view) !== path) continue;
		view.dispatch({ effects: setCursors.of(cursors) });
	}
}
