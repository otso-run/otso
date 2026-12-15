/**
 * The Base the plugin can create for the drafts folder: a table of drafts, a board by post type
 * (dragging a card to another column changes the draft's type, which syncs like any edit), and
 * a table of what was published from Obsidian.
 */
const quote = (value: string) => JSON.stringify(value);
/** A YAML single-quoted string. */
const yaml = (value: string) => `'${value.replace(/'/g, "''")}'`;

export function draftsBase(folder: string, published: string): string {
	const drafts = `file.inFolder(${quote(folder)})`;
	const posted = `file.inFolder(${quote(published)})`;
	return `# Made by the Otso plugin. Edit it as you like; the plugin won't overwrite it.
filters:
  and:
    - 'file.ext == "md"'
    - or:
        - ${yaml(drafts)}
        - ${yaml(posted)}
    - not:
        - ${yaml(`file.inFolder(${quote(folder.replace(/\/+$/, '') + '/media')})`)}
formulas:
  edited: 'file.mtime.relative()'
properties:
  note.type:
    displayName: Type
  note.title:
    displayName: Title
  note.tags:
    displayName: Tags
  note.target:
    displayName: Responds to
  note.url:
    displayName: Post
  formula.edited:
    displayName: Edited
views:
  - type: table
    name: Drafts
    filters: ${yaml(drafts)}
    order:
      - file.name
      - type
      - title
      - tags
      - target
      - formula.edited
    sort:
      - property: file.mtime
        direction: DESC
  - type: kanban
    name: By type
    filters: ${yaml(drafts)}
    groupBy:
      property: note.type
      direction: ASC
    groupOrder:
      - note
      - article
      - photo
      - reply
      - bookmark
      - like
      - repost
      - event
      - review
    order:
      - file.name
      - title
      - tags
  - type: table
    name: Published
    filters: ${yaml(posted)}
    order:
      - file.name
      - type
      - url
      - tags
    sort:
      - property: file.mtime
        direction: DESC
`;
}
