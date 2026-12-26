#!/usr/bin/env python3
"""Writes a made-up data folder for trying the app on a computer and taking screenshots.

Everything here is invented (example.com). The account points at a port where nothing listens,
so the app behaves as if it were offline: posts wait in the queue.

    python3 scripts/demo-data.py /tmp/otso-demo
    OTSO_DATA_DIR=/tmp/otso-demo OTSO_ALLOW_LOCAL_HTTP=1 ./otso
"""
import json
import os, os, sys

root = sys.argv[1] if len(sys.argv) > 1 else "/tmp/otso-demo"
for d in ("drafts", "outbox", "media"):
    os.makedirs(os.path.join(root, d), exist_ok=True)

def write(name, obj):
    with open(os.path.join(root, name), "w") as f:
        json.dump(obj, f, indent=1)

write("account.json", {
    "account": {"me": "https://example.com/", "micropub": "http://127.0.0.1:9/micropub",
                "tokenEndpoint": "", "scope": "create update delete media"},
    "token": "demo-token",
})
os.chmod(os.path.join(root, "account.json"), 0o600)
write("config.json", {
    "syndicate-to": [
        {"uid": "https://bsky.app/profile/example.com", "name": "Bluesky", "service": {"name": "Bluesky"}},
        {"uid": "https://social.example/@writer", "name": "Mastodon", "service": {"name": "Mastodon"}},
    ],
    "channels": [], "visibility": ["public", "unlisted", "private"],
    "syndication-thread": {"max-posts": 10, "link-placeholder": "{link}"},
})
posts = [
    {"url": "https://example.com/2026/12/04/heron", "kind": "photo", "text": "A heron on the river this morning, standing very still.",
     "photo": "https://example.com/media/heron.jpg", "photoAlt": "A grey heron in shallow water", "published": "2026-12-04T08:12:00Z",
     "syndication": ["https://bsky.app/profile/example.com/post/1"]},
    {"url": "https://example.com/2026/12/03/notes-on-paper", "kind": "article", "name": "Notes on writing on paper",
     "text": "Writing on an e-ink tablet is slower, and that is the point. Drafts sit for a day before they go out.",
     "published": "2026-12-03T19:40:00Z", "categories": ["writing", "tools"]},
    {"url": "https://example.com/2026/12/02/reply", "kind": "reply", "target": "https://blog.example.org/on-quiet-software",
     "text": "Yes. Quiet software is the kind you forget you are using.", "published": "2026-12-02T12:00:00Z"},
    {"url": "https://example.com/2026/12/01/bookmark", "kind": "bookmark", "name": "A guide to IndieWeb building blocks",
     "target": "https://indieweb.example.net/guide", "published": "2026-12-01T09:30:00Z"},
    {"url": "https://example.com/2026/11/30/note", "kind": "note", "text": "First snow. The whole street went quiet.",
     "published": "2026-11-30T22:05:00Z"},
]
# OTSO_DEMO_POSTS=1400 adds made-up filler posts, to check the app stays quick with a big site.
for i in range(int(os.environ.get("OTSO_DEMO_POSTS", "0"))):
    posts.append({"url": f"https://example.com/2025/{i % 12 + 1:02d}/{i % 28 + 1:02d}/filler-{i}", "kind": "note",
                  "text": ("Filler post number %d. " % i) * 40,
                  "published": f"2025-{i % 12 + 1:02d}-{i % 28 + 1:02d}T12:00:00Z"})
write("library.json", {"posts": posts, "source": "micropub", "complete": True, "synced": "2026-12-05T09:00:00Z"})
write("follows.json", {"site": "https://example.com/", "updated": {"bluesky": 4102444800000, "mastodon": 4102444800000}, "accounts": [
    {"service": "bluesky", "handle": "alder.example", "name": "Alder"},
    {"service": "bluesky", "handle": "birch.example", "name": "Birch Alcott"},
    {"service": "mastodon", "handle": "alma@social.example", "name": "Alma"},
]})
write("drafts/demo-draft.json", {"id": "demo-draft", "kind": "article", "title": "What I read in November",
                                  "content": "Three books, one long essay, and a lot of train timetables.",
                                  "modified": "2026-12-05T10:00:00.000Z", "fields": {}, "legs": [], "attachments": [], "syndication": []})
write("outbox/demo-queued.json", {"id": "demo-queued", "action": "publish", "title": "Written on the train",
                                   "status": "queued", "error": "", "attempts": 2, "queued": "2026-12-05T10:30:00Z",
                                   "draft": {"id": "demo-queued", "kind": "note", "content": "Written on the train", "fields": {}, "legs": [], "attachments": []}})
print(root)
