import { describe, expect, test } from 'bun:test';
import * as Automerge from '@automerge/automerge';
import { applyFields, empty, readDoc } from '../src/doc';

const fields = (meta: Record<string, any>) => ({ type: 'note', title: '', body: '', meta });
const pic = (file: string, alt?: string) => ({ file, type: 'image/jpeg', ...(alt ? { alt } : {}) });

describe('meta written in place', () => {
	test('pictures and fields changed on two devices both stay', () => {
		const base = applyFields(empty(), 'D1', fields({ attachments: [pic('media/a.jpg'), pic('media/b.jpg')], fields: { start: '9', end: '10' } }), 1);
		let a = Automerge.clone(base, { actor: 'aa' });
		let b = Automerge.clone(base, { actor: 'bb' });
		a = applyFields(a, 'D1', fields({ attachments: [pic('media/a.jpg', 'Sea'), pic('media/b.jpg'), pic('media/c.jpg')], fields: { start: '8', end: '10' } }), 2);
		b = applyFields(b, 'D1', fields({ attachments: [pic('media/a.jpg'), pic('media/b.jpg', 'Hill'), pic('media/d.jpg')], fields: { start: '9', end: '11' } }), 3);
		const meta = readDoc(Automerge.merge(a, b), 'D1').meta as any;
		expect(meta.fields).toEqual({ start: '8', end: '11' });
		expect(meta.attachments.slice(0, 2)).toEqual([pic('media/a.jpg', 'Sea'), pic('media/b.jpg', 'Hill')]);
		expect(meta.attachments.map((p: any) => p.file).sort()).toEqual(['media/a.jpg', 'media/b.jpg', 'media/c.jpg', 'media/d.jpg']);
	});

	test('removing and reordering pictures is written exactly, and again changes nothing', () => {
		let doc = applyFields(empty(), 'D1', fields({ attachments: [pic('media/a.jpg'), pic('media/b.jpg'), pic('media/c.jpg')] }), 1);
		const wanted = [pic('media/c.jpg', 'C'), pic('media/a.jpg')];
		doc = applyFields(doc, 'D1', fields({ attachments: wanted }), 2);
		expect(readDoc(doc, 'D1').meta.attachments).toEqual(wanted);
		expect(applyFields(doc, 'D1', fields({ attachments: wanted }), 3)).toBe(doc);
	});
});
