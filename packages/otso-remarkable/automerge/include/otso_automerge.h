// The drafts hub's Automerge document, through the C API of the otso_automerge Rust library.
// Drafts go in and come out as JSON: {"id", "type", "title", "body", "meta": {...}}, with "position"
// when the draft has one, and reads add "created", "modified" (milliseconds) and "deleted". Free what a call returns with the matching
// otso_*_free function.
#pragma once
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

typedef struct OtsoDoc OtsoDoc;
typedef struct OtsoSync OtsoSync;

OtsoDoc *otso_doc_new(void);
OtsoDoc *otso_doc_load(const uint8_t *data, size_t len); // null when the bytes aren't a document
OtsoDoc *otso_doc_fork(OtsoDoc *doc);
void otso_doc_free(OtsoDoc *doc);
uint8_t *otso_doc_save(OtsoDoc *doc, size_t *len);
int32_t otso_doc_merge(OtsoDoc *doc, OtsoDoc *other);           // 0 on success
char *otso_doc_heads(OtsoDoc *doc);                              // JSON array of sorted hex strings
int32_t otso_doc_write(OtsoDoc *doc, const char *draft, int64_t now); // 1 changed, 0 not, -1 error
char *otso_doc_read(OtsoDoc *doc);                               // null when the document is empty
void otso_doc_delete(OtsoDoc *doc, int64_t now);
void otso_doc_revive(OtsoDoc *doc, int64_t now);
int32_t otso_doc_is_deleted(OtsoDoc *doc);
int32_t otso_doc_is_empty(OtsoDoc *doc);
// Cursors on the body text, for the hub's presence frames. Positions count Unicode code points.
char *otso_doc_cursor(OtsoDoc *doc, int64_t index);                  // null at the end of the text
int64_t otso_doc_cursor_index(OtsoDoc *doc, const char *cursor, int64_t index); // cursor may be null; -1 when unplaced

OtsoSync *otso_sync_new(void);
void otso_sync_free(OtsoSync *state);
uint8_t *otso_sync_generate(OtsoDoc *doc, OtsoSync *state, size_t *len); // null when there's nothing to send
int32_t otso_sync_receive(OtsoDoc *doc, OtsoSync *state, const uint8_t *data, size_t len); // 0 on success
int32_t otso_sync_in_sync(OtsoDoc *doc, OtsoSync *state);

void otso_bytes_free(uint8_t *data, size_t len);
void otso_string_free(char *s);

#ifdef __cplusplus
}
#endif
