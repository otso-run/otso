//! A draft as the drafts hub keeps it: one Automerge document, laid out as the Android app and the
//! hub write it (`id` and `type` scalar strings, `title` and `body` text objects, every other front
//! matter key under `meta`, `created`, `modified`, `deleted` and, once the draft was moved in the
//! person's own order, `position`).
//!
//! The tablet's C++ talks to it through a small C API in JSON, so it never handles Automerge
//! objects itself. `include/otso_automerge.h` declares it.

use automerge::sync::{self, SyncDoc};
use automerge::transaction::Transactable;
use automerge::{AutoCommit, ObjId, ObjType, ReadDoc, ScalarValue, TextEncoding, Value, ROOT};
use serde_json::{Map, Number, Value as Json};
use std::ffi::{c_char, CStr, CString};

// ---------------------------------------------------------------------------------------------
// The document

/// Writes `draft` (`{id, type, title, body, meta}`, and `position` when it has one) into `doc` with the smallest edits: text changes
/// become splices and a meta key is only written when its value differs. A deleted draft only comes
/// back when something changed. Returns whether anything changed.
pub fn write(doc: &mut AutoCommit, draft: &Json, now: i64) -> Result<bool, automerge::AutomergeError> {
    let mut changed = false;
    let str_of = |key: &str| draft.get(key).and_then(Json::as_str).unwrap_or("").to_string();
    for key in ["id", "type"] {
        let wanted = str_of(key);
        if scalar_string(doc, &ROOT, key).as_deref() != Some(wanted.as_str()) {
            doc.put(ROOT, key, wanted)?;
            changed = true;
        }
    }
    for key in ["title", "body"] {
        changed |= write_text(doc, key, &str_of(key))?;
    }

    let wanted = draft.get("meta").and_then(Json::as_object).cloned().unwrap_or_default();
    let meta = match doc.get(ROOT, "meta")? {
        Some((Value::Object(ObjType::Map), id)) => id,
        _ => {
            changed = true;
            doc.put_object(ROOT, "meta", ObjType::Map)?
        }
    };
    changed |= update_map(doc, &meta, &wanted)?;

    if changed && is_deleted(doc) {
        doc.put(ROOT, "deleted", false)?;
    }
    if doc.get(ROOT, "created")?.is_none() {
        doc.put(ROOT, "created", now)?;
        changed = true;
    }
    if changed {
        doc.put(ROOT, "modified", now)?;
    }
    // Moving a draft in the list isn't an edit: when it last changed stays as it was.
    if let Some(wanted) = draft.get("position").and_then(Json::as_f64) {
        if position(doc) != Some(wanted) {
            doc.put(ROOT, "position", wanted)?;
            changed = true;
        }
    }
    if changed {
        // Each write is its own change, so a version written just before another stays in the history.
        doc.commit();
    }
    Ok(changed)
}

/// The draft the document holds, as `{id, type, title, body, meta, created, modified, deleted}`
/// and `position` where it has one, or None when the document is empty.
pub fn read(doc: &mut AutoCommit) -> Option<Json> {
    if doc.get_heads().is_empty() {
        return None;
    }
    let mut out = Map::new();
    for key in ["id", "type", "title", "body"] {
        let value = match doc.get(ROOT, key).ok().flatten() {
            Some((Value::Object(ObjType::Text), id)) => doc.text(&id).unwrap_or_default(),
            Some((Value::Scalar(s), _)) => scalar_text(&s),
            _ => String::new(),
        };
        out.insert(key.into(), Json::String(value));
    }
    let mut meta = match doc.get(ROOT, "meta").ok().flatten() {
        Some((Value::Object(_), id)) => to_json(doc, &id),
        _ => Json::Object(Map::new()),
    };
    if let Json::Object(map) = &mut meta {
        for value in map.values_mut() {
            if let Json::Array(items) = value {
                one_per_file(items);
            }
        }
    }
    out.insert("meta".into(), if meta.is_object() { meta } else { Json::Object(Map::new()) });
    out.insert("created".into(), Json::from(number(doc, "created")));
    out.insert("modified".into(), Json::from(number(doc, "modified")));
    out.insert("deleted".into(), Json::Bool(is_deleted(doc)));
    if let Some(place) = position(doc) {
        out.insert("position".into(), Json::from(place));
    }
    Some(Json::Object(out))
}

/// Keeps the first entry for each `file` in a list of pictures. Two devices moving the same picture at the same
/// time each insert it anew, and Automerge keeps both; the next write removes the extra one from the document.
fn one_per_file(items: &mut Vec<Json>) {
    if !items.iter().all(|item| item.get("file").and_then(Json::as_str).is_some()) {
        return;
    }
    let mut seen = std::collections::HashSet::new();
    items.retain(|item| seen.insert(item["file"].as_str().unwrap_or_default().to_string()));
}

/// Marks the draft deleted, as the hub does for DELETE. Its history stays.
pub fn delete(doc: &mut AutoCommit, now: i64) -> Result<(), automerge::AutomergeError> {
    doc.put(ROOT, "deleted", true)?;
    doc.put(ROOT, "modified", now)?;
    doc.commit();
    Ok(())
}

/// Brings a deleted draft back exactly as the document holds it.
pub fn revive(doc: &mut AutoCommit, now: i64) -> Result<(), automerge::AutomergeError> {
    if is_deleted(doc) {
        doc.put(ROOT, "deleted", false)?;
        doc.put(ROOT, "modified", now)?;
        doc.commit();
    }
    Ok(())
}

pub fn is_deleted(doc: &AutoCommit) -> bool {
    matches!(doc.get(ROOT, "deleted"), Ok(Some((Value::Scalar(s), _))) if matches!(s.as_ref(), ScalarValue::Boolean(true)))
}

/// Where the draft is in the person's own order (highest first): where it was moved to, else when it was made.
pub fn position(doc: &AutoCommit) -> Option<f64> {
    decimal(doc, "position").or_else(|| decimal(doc, "created").filter(|made| *made > 0.0))
}

/// Heads as sorted hex strings.
pub fn heads(doc: &mut AutoCommit) -> Vec<String> {
    let mut heads: Vec<String> = doc.get_heads().iter().map(|h| h.to_string()).collect();
    heads.sort();
    heads
}

/// True when the peer behind `state` has everything this document has, and the other way round.
pub fn in_sync(doc: &mut AutoCommit, state: &sync::State) -> bool {
    let mut ours = doc.get_heads();
    ours.sort();
    match &state.their_heads {
        Some(theirs) => {
            let mut theirs = theirs.clone();
            theirs.sort();
            theirs == ours && doc.has_our_changes(state)
        }
        None => false,
    }
}

// ---------------------------------------------------------------------------------------------
// Cursors: where each device's caret is in `body`, for the hub's presence frames

fn body_text(doc: &AutoCommit) -> Option<ObjId> {
    match doc.get(ROOT, "body").ok().flatten() {
        Some((Value::Object(ObjType::Text), id)) => Some(id),
        _ => None,
    }
}

/// Converts between the document's own text units and Unicode code points, which presence frames count in.
fn to_units(doc: &AutoCommit, text: &str, chars: usize) -> usize {
    let end = text.char_indices().nth(chars).map(|(i, _)| i).unwrap_or(text.len());
    width(doc.text_encoding(), &text[..end])
}

fn to_chars(doc: &AutoCommit, text: &str, units: usize) -> usize {
    let encoding = doc.text_encoding();
    let (mut seen, mut chars) = (0, 0);
    for c in text.chars() {
        if seen >= units {
            break;
        }
        seen += width(encoding, c.encode_utf8(&mut [0; 4]));
        chars += 1;
    }
    chars
}

/// An Automerge cursor on the character at `index` (in code points) of `body`, as the other apps' bindings
/// write it. None at the very end of the text, where there is no character to point at, or without a body.
pub fn cursor(doc: &AutoCommit, index: usize) -> Option<String> {
    let body = body_text(doc)?;
    let text = doc.text(&body).ok()?;
    if index >= text.chars().count() {
        return None;
    }
    doc.get_cursor(&body, to_units(doc, &text, index), None).ok().map(|c| c.to_string())
}

/// Where another device's caret is in `body`, in code points: its cursor when this document knows that
/// character, else `index`, kept within the text. None without a body or anything to place.
pub fn cursor_index(doc: &AutoCommit, cursor: Option<&str>, index: Option<usize>) -> Option<usize> {
    let body = body_text(doc);
    let text = body.as_ref().and_then(|b| doc.text(b).ok()).unwrap_or_default();
    let length = text.chars().count();
    if let (Some(body), Some(cursor)) = (&body, cursor) {
        if let Ok(cursor) = automerge::Cursor::try_from(cursor) {
            if let Ok(units) = doc.get_cursor_position(body, &cursor, None) {
                return Some(to_chars(doc, &text, units).min(length));
            }
        }
    }
    index.map(|i| i.min(length))
}

// ---------------------------------------------------------------------------------------------
// Helpers

fn scalar_string(doc: &AutoCommit, obj: &ObjId, key: &str) -> Option<String> {
    match doc.get(obj, key).ok().flatten() {
        Some((Value::Scalar(s), _)) => match s.as_ref() {
            ScalarValue::Str(text) => Some(text.to_string()),
            _ => None,
        },
        Some((Value::Object(ObjType::Text), id)) => doc.text(&id).ok(),
        _ => None,
    }
}

fn scalar_text(s: &ScalarValue) -> String {
    match s {
        ScalarValue::Str(text) => text.to_string(),
        ScalarValue::Int(n) => n.to_string(),
        ScalarValue::Uint(n) => n.to_string(),
        ScalarValue::F64(n) => n.to_string(),
        ScalarValue::Boolean(b) => b.to_string(),
        _ => String::new(),
    }
}

fn number(doc: &AutoCommit, key: &str) -> i64 {
    match doc.get(ROOT, key).ok().flatten() {
        Some((Value::Scalar(s), _)) => match s.as_ref() {
            ScalarValue::Int(n) | ScalarValue::Timestamp(n) => *n,
            ScalarValue::Uint(n) => *n as i64,
            ScalarValue::F64(n) => *n as i64,
            ScalarValue::Counter(c) => i64::from(c),
            _ => 0,
        },
        _ => 0,
    }
}

fn decimal(doc: &AutoCommit, key: &str) -> Option<f64> {
    match doc.get(ROOT, key).ok().flatten() {
        Some((Value::Scalar(s), _)) => match s.as_ref() {
            ScalarValue::F64(n) => Some(*n).filter(|n| n.is_finite()),
            ScalarValue::Int(n) | ScalarValue::Timestamp(n) => Some(*n as f64),
            ScalarValue::Uint(n) => Some(*n as f64),
            _ => None,
        },
        _ => None,
    }
}

/// Length of `s` in the units the document counts text in.
fn width(encoding: TextEncoding, s: &str) -> usize {
    match encoding {
        TextEncoding::Utf8CodeUnit => s.len(),
        TextEncoding::Utf16CodeUnit => s.encode_utf16().count(),
        _ => s.chars().count(),
    }
}

/// Makes the text at `key` read `wanted` with one splice over what differs.
fn write_text(doc: &mut AutoCommit, key: &str, wanted: &str) -> Result<bool, automerge::AutomergeError> {
    let id = match doc.get(ROOT, key)? {
        Some((Value::Object(ObjType::Text), id)) => id,
        _ => {
            let id = doc.put_object(ROOT, key, ObjType::Text)?;
            if !wanted.is_empty() {
                doc.splice_text(&id, 0, 0, wanted)?;
            }
            return Ok(true);
        }
    };
    let old = doc.text(&id)?;
    if old == wanted {
        return Ok(false);
    }
    let a: Vec<char> = old.chars().collect();
    let b: Vec<char> = wanted.chars().collect();
    let mut start = 0;
    while start < a.len() && start < b.len() && a[start] == b[start] {
        start += 1;
    }
    let mut end = 0;
    while end < a.len() - start && end < b.len() - start && a[a.len() - 1 - end] == b[b.len() - 1 - end] {
        end += 1;
    }
    let encoding = doc.text_encoding();
    let prefix: String = a[..start].iter().collect();
    let removed: String = a[start..a.len() - end].iter().collect();
    let inserted: String = b[start..b.len() - end].iter().collect();
    doc.splice_text(&id, width(encoding, &prefix), width(encoding, &removed) as isize, &inserted)?;
    Ok(true)
}

/// Makes the map at `obj` hold `wanted`, changing only keys whose values differ. A nested map is updated
/// key by key rather than replaced, so two devices changing different keys of `fields` both keep theirs.
fn update_map(doc: &mut AutoCommit, obj: &ObjId, wanted: &Map<String, Json>) -> Result<bool, automerge::AutomergeError> {
    let mut changed = false;
    let current = match to_json(doc, obj) { Json::Object(map) => map, _ => Map::new() };
    for key in current.keys() {
        if !wanted.contains_key(key) {
            doc.delete(obj, key.as_str())?;
            changed = true;
        }
    }
    for (key, value) in wanted {
        if current.get(key) == Some(value) {
            continue;
        }
        match (value, doc.get(obj, key.as_str())?) {
            (Json::Object(entries), Some((Value::Object(ObjType::Map), child))) => {
                changed |= update_map(doc, &child, entries)?;
                continue;
            }
            (Json::Array(items), Some((Value::Object(ObjType::List), child))) if keyed(items).is_some() => {
                changed |= update_list(doc, &child, items)?;
                continue;
            }
            _ => {}
        }
        put(doc, obj, Place::Key(key), value)?;
        changed = true;
    }
    Ok(changed)
}

/// The `file` of each entry, when every entry is a map with a distinct one, as in `attachments`.
fn keyed(items: &[Json]) -> Option<Vec<&str>> {
    let keys: Option<Vec<&str>> = items.iter().map(|item| item.get("file").and_then(Json::as_str)).collect();
    let keys = keys?;
    let distinct: std::collections::HashSet<&str> = keys.iter().copied().collect();
    (distinct.len() == keys.len()).then_some(keys)
}

/// Makes the list at `obj` hold `wanted`, a list of maps told apart by `file` (pictures and drawings). Entries
/// are changed in place, removed or inserted one by one rather than the list being replaced, so two devices
/// changing or adding different pictures at the same time both keep their change.
fn update_list(doc: &mut AutoCommit, obj: &ObjId, wanted: &[Json]) -> Result<bool, automerge::AutomergeError> {
    let keys = keyed(wanted).unwrap_or_default();
    let file_at = |doc: &AutoCommit, i: usize| -> Option<String> {
        match doc.get(obj, i).ok().flatten() {
            Some((Value::Object(ObjType::Map), id)) => match doc.get(&id, "file").ok().flatten() {
                Some((Value::Scalar(s), _)) => match s.as_ref() { ScalarValue::Str(t) => Some(t.to_string()), _ => None },
                _ => None,
            },
            _ => None,
        }
    };
    let mut changed = false;
    // Entries that are gone, or that aren't maps with a file, or repeat one seen before.
    let mut seen = std::collections::HashSet::new();
    let mut i = 0;
    while i < doc.length(obj) {
        match file_at(doc, i) {
            Some(file) if keys.contains(&file.as_str()) && seen.insert(file.clone()) => i += 1,
            _ => {
                doc.delete(obj, i)?;
                changed = true;
            }
        }
    }
    // What is left is in the list's order; walk the wanted order, moving (delete + insert) only what's out of place.
    for (i, (item, key)) in wanted.iter().zip(&keys).enumerate() {
        let here = file_at(doc, i);
        if here.as_deref() == Some(*key) {
            if let (Json::Object(entries), Some((Value::Object(ObjType::Map), child))) = (item, doc.get(obj, i)?) {
                changed |= update_map(doc, &child, entries)?;
            }
            continue;
        }
        if let Some(at) = (i + 1..doc.length(obj)).find(|&j| file_at(doc, j).as_deref() == Some(*key)) {
            doc.delete(obj, at)?;
        }
        put(doc, obj, Place::Index(i), item)?;
        changed = true;
    }
    Ok(changed)
}

enum Place<'a> {
    Key(&'a str),
    Index(usize),
}

fn put(doc: &mut AutoCommit, obj: &ObjId, place: Place, value: &Json) -> Result<(), automerge::AutomergeError> {
    let object = |doc: &mut AutoCommit, kind: ObjType| match place {
        Place::Key(k) => doc.put_object(obj, k, kind),
        Place::Index(i) => doc.insert_object(obj, i, kind),
    };
    match value {
        Json::Array(items) => {
            let list = object(doc, ObjType::List)?;
            for (i, item) in items.iter().enumerate() {
                put(doc, &list, Place::Index(i), item)?;
            }
        }
        Json::Object(entries) => {
            let map = object(doc, ObjType::Map)?;
            for (k, item) in entries {
                put(doc, &map, Place::Key(k), item)?;
            }
        }
        scalar => {
            let s = match scalar {
                Json::String(text) => ScalarValue::Str(text.as_str().into()),
                Json::Bool(b) => ScalarValue::Boolean(*b),
                Json::Number(n) => n.as_i64().map(ScalarValue::Int).unwrap_or_else(|| ScalarValue::F64(n.as_f64().unwrap_or(0.0))),
                _ => ScalarValue::Null,
            };
            match place {
                Place::Key(k) => doc.put(obj, k, s)?,
                Place::Index(i) => doc.insert(obj, i, s)?,
            }
        }
    }
    Ok(())
}

fn to_json(doc: &AutoCommit, obj: &ObjId) -> Json {
    match doc.object_type(obj) {
        Ok(ObjType::Map) | Ok(ObjType::Table) => {
            let mut map = Map::new();
            for key in doc.keys(obj) {
                if let Ok(Some(value)) = doc.get(obj, key.as_str()) {
                    map.insert(key, value_json(doc, value));
                }
            }
            Json::Object(map)
        }
        Ok(ObjType::List) => {
            let items = (0..doc.length(obj)).filter_map(|i| doc.get(obj, i).ok().flatten().map(|v| value_json(doc, v))).collect();
            Json::Array(items)
        }
        Ok(ObjType::Text) => Json::String(doc.text(obj).unwrap_or_default()),
        Err(_) => Json::Null,
    }
}

fn value_json(doc: &AutoCommit, (value, id): (Value<'_>, ObjId)) -> Json {
    match value {
        Value::Object(_) => to_json(doc, &id),
        Value::Scalar(s) => match s.as_ref() {
            ScalarValue::Str(text) => Json::String(text.to_string()),
            ScalarValue::Int(n) | ScalarValue::Timestamp(n) => Json::from(*n),
            ScalarValue::Uint(n) => Json::from(*n),
            ScalarValue::F64(n) => Number::from_f64(*n).map(Json::Number).unwrap_or(Json::Null),
            ScalarValue::Counter(c) => Json::from(i64::from(c)),
            ScalarValue::Boolean(b) => Json::Bool(*b),
            _ => Json::Null,
        },
    }
}

// ---------------------------------------------------------------------------------------------
// C API. Every pointer it returns is freed with the matching otso_*_free call.

pub struct OtsoDoc(AutoCommit);
pub struct OtsoSync(sync::State);

fn boxed_bytes(bytes: Vec<u8>, len: *mut usize) -> *mut u8 {
    let mut bytes = bytes.into_boxed_slice();
    unsafe { *len = bytes.len() };
    let ptr = bytes.as_mut_ptr();
    std::mem::forget(bytes);
    ptr
}

fn c_string(s: String) -> *mut c_char {
    CString::new(s).map(CString::into_raw).unwrap_or(std::ptr::null_mut())
}

unsafe fn slice<'a>(data: *const u8, len: usize) -> &'a [u8] {
    if data.is_null() || len == 0 { &[] } else { std::slice::from_raw_parts(data, len) }
}

#[no_mangle]
pub extern "C" fn otso_doc_new() -> *mut OtsoDoc {
    Box::into_raw(Box::new(OtsoDoc(AutoCommit::new())))
}

/// Null when the bytes aren't an Automerge document.
#[no_mangle]
pub unsafe extern "C" fn otso_doc_load(data: *const u8, len: usize) -> *mut OtsoDoc {
    match AutoCommit::load(slice(data, len)) {
        Ok(doc) => Box::into_raw(Box::new(OtsoDoc(doc))),
        Err(_) => std::ptr::null_mut(),
    }
}

#[no_mangle]
pub unsafe extern "C" fn otso_doc_fork(doc: *mut OtsoDoc) -> *mut OtsoDoc {
    Box::into_raw(Box::new(OtsoDoc((*doc).0.fork())))
}

#[no_mangle]
pub unsafe extern "C" fn otso_doc_free(doc: *mut OtsoDoc) {
    if !doc.is_null() { drop(Box::from_raw(doc)); }
}

#[no_mangle]
pub unsafe extern "C" fn otso_doc_save(doc: *mut OtsoDoc, len: *mut usize) -> *mut u8 {
    boxed_bytes((*doc).0.save(), len)
}

#[no_mangle]
pub unsafe extern "C" fn otso_bytes_free(data: *mut u8, len: usize) {
    if !data.is_null() { drop(Box::from_raw(std::ptr::slice_from_raw_parts_mut(data, len))); }
}

#[no_mangle]
pub unsafe extern "C" fn otso_string_free(s: *mut c_char) {
    if !s.is_null() { drop(CString::from_raw(s)); }
}

/// 0 on success.
#[no_mangle]
pub unsafe extern "C" fn otso_doc_merge(doc: *mut OtsoDoc, other: *mut OtsoDoc) -> i32 {
    if (*doc).0.merge(&mut (*other).0).is_ok() { 0 } else { -1 }
}

/// The heads, as a JSON array of sorted hex strings.
#[no_mangle]
pub unsafe extern "C" fn otso_doc_heads(doc: *mut OtsoDoc) -> *mut c_char {
    c_string(Json::from(heads(&mut (*doc).0)).to_string())
}

/// 1 when something changed, 0 when not, -1 when `draft` isn't JSON or the write failed.
#[no_mangle]
pub unsafe extern "C" fn otso_doc_write(doc: *mut OtsoDoc, draft: *const c_char, now: i64) -> i32 {
    let Ok(text) = CStr::from_ptr(draft).to_str() else { return -1 };
    let Ok(json) = serde_json::from_str::<Json>(text) else { return -1 };
    match write(&mut (*doc).0, &json, now) {
        Ok(changed) => changed as i32,
        Err(_) => {
            (*doc).0.rollback();
            -1
        }
    }
}

/// The draft as JSON, or null when the document is empty.
#[no_mangle]
pub unsafe extern "C" fn otso_doc_read(doc: *mut OtsoDoc) -> *mut c_char {
    read(&mut (*doc).0).map(|j| c_string(j.to_string())).unwrap_or(std::ptr::null_mut())
}

#[no_mangle]
pub unsafe extern "C" fn otso_doc_delete(doc: *mut OtsoDoc, now: i64) {
    let _ = delete(&mut (*doc).0, now);
}

#[no_mangle]
pub unsafe extern "C" fn otso_doc_revive(doc: *mut OtsoDoc, now: i64) {
    let _ = revive(&mut (*doc).0, now);
}

#[no_mangle]
pub unsafe extern "C" fn otso_doc_is_deleted(doc: *mut OtsoDoc) -> i32 {
    is_deleted(&(*doc).0) as i32
}

#[no_mangle]
pub unsafe extern "C" fn otso_doc_is_empty(doc: *mut OtsoDoc) -> i32 {
    (*doc).0.get_heads().is_empty() as i32
}

/// An Automerge cursor on the character at `index` (code points) of the body, or null at the end of the text.
#[no_mangle]
pub unsafe extern "C" fn otso_doc_cursor(doc: *mut OtsoDoc, index: i64) -> *mut c_char {
    if index < 0 {
        return std::ptr::null_mut();
    }
    cursor(&(*doc).0, index as usize).map(c_string).unwrap_or(std::ptr::null_mut())
}

/// Where a cursor (or null) points in the body, in code points, falling back to `index` (or -1 for none).
/// -1 when neither places it.
#[no_mangle]
pub unsafe extern "C" fn otso_doc_cursor_index(doc: *mut OtsoDoc, cursor: *const c_char, index: i64) -> i64 {
    let cursor = if cursor.is_null() { None } else { CStr::from_ptr(cursor).to_str().ok() };
    let index = (index >= 0).then_some(index as usize);
    cursor_index(&(*doc).0, cursor, index).map(|i| i as i64).unwrap_or(-1)
}

#[no_mangle]
pub extern "C" fn otso_sync_new() -> *mut OtsoSync {
    Box::into_raw(Box::new(OtsoSync(sync::State::new())))
}

#[no_mangle]
pub unsafe extern "C" fn otso_sync_free(state: *mut OtsoSync) {
    if !state.is_null() { drop(Box::from_raw(state)); }
}

/// The next message for the peer, or null when there is nothing to send.
#[no_mangle]
pub unsafe extern "C" fn otso_sync_generate(doc: *mut OtsoDoc, state: *mut OtsoSync, len: *mut usize) -> *mut u8 {
    let sync = (*doc).0.sync();
    match sync.generate_sync_message(&mut (*state).0) {
        Some(message) => boxed_bytes(message.encode(), len),
        None => std::ptr::null_mut(),
    }
}

/// 0 on success, -1 when the message can't be read.
#[no_mangle]
pub unsafe extern "C" fn otso_sync_receive(doc: *mut OtsoDoc, state: *mut OtsoSync, data: *const u8, len: usize) -> i32 {
    let Ok(message) = sync::Message::decode(slice(data, len)) else { return -1 };
    let mut sync = (*doc).0.sync();
    if sync.receive_sync_message(&mut (*state).0, message).is_ok() { 0 } else { -1 }
}

#[no_mangle]
pub unsafe extern "C" fn otso_sync_in_sync(doc: *mut OtsoDoc, state: *mut OtsoSync) -> i32 {
    in_sync(&mut (*doc).0, &(*state).0) as i32
}
