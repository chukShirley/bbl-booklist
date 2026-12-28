#!/usr/bin/env python3
"""Export the SQLite catalog into the compact JSON consumed by the Book Scout PWA."""

import json
import re
import sqlite3
from collections import defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DATABASE = ROOT / "app" / "src" / "main" / "assets" / "book-scout.db"
OUTPUT = ROOT / "web" / "catalog.json"
OPEN_LIBRARY = ROOT / "data" / "open-library-isbns.json"
LIBRARY_OF_CONGRESS = ROOT / "data" / "loc-isbns.json"

def valid_isbn13(value):
    value = re.sub(r"[\s-]", "", str(value)).upper()
    if re.fullmatch(r"\d{9}[\dX]", value):
        digits = [10 if digit == "X" else int(digit) for digit in value]
        if sum((10 - index) * digit for index, digit in enumerate(digits)) % 11:
            return None
        stem = "978" + value[:9]
        return stem + str(-sum(int(d) * (1 + 2 * (i % 2)) for i, d in enumerate(stem)) % 10)
    if re.fullmatch(r"97[89]\d{10}", value):
        if sum(int(d) * (1 + 2 * (i % 2)) for i, d in enumerate(value)) % 10 == 0:
            return value
    return None


def main():
    db = sqlite3.connect(DATABASE)
    rows = db.execute(
        "SELECT id,title,normalized_title,author,normalized_author "
        "FROM books ORDER BY title COLLATE NOCASE,author COLLATE NOCASE"
    ).fetchall()
    isbns = dict(db.execute(
        "SELECT book_id,value FROM book_identifiers WHERE scheme='ISBN13' "
        "AND value NOT IN (SELECT value FROM enrichment_identifiers) ORDER BY book_id"
    ))
    local = defaultdict(list)
    identifiers = defaultdict(set)
    for book_id, value in db.execute(
        "SELECT book_id,value FROM book_identifiers ORDER BY length(value) DESC,value"
    ):
        local[book_id].append(value)
        if isbn := valid_isbn13(value):
            identifiers[isbn].add(book_id)
    for book_id, raw in db.execute("SELECT book_id,raw_json FROM inventory_records"):
        record = json.loads(raw)
        for value in [record.get("originalisbn"), *(record.get("ean") or [])]:
            if isbn := valid_isbn13(value):
                identifiers[isbn].add(book_id)
    if OPEN_LIBRARY.exists():
        local_isbns = set(identifiers)
        books_by_name = defaultdict(list)
        for book_id, title, _, author, _ in rows:
            books_by_name[title, author].append(book_id)
        for title, author, value, _edition in json.loads(OPEN_LIBRARY.read_text(encoding="utf-8")):
            book_ids = books_by_name[title, author]
            if len(book_ids) == 1 and (isbn := valid_isbn13(value)) and isbn not in local_isbns:
                identifiers[isbn].add(book_ids[0])
    editions = defaultdict(list)
    for isbn, book_ids in sorted(identifiers.items()):
        if len(book_ids) == 1:
            editions[next(iter(book_ids))].append(isbn)
    reviewed_sources = [path for path in (LIBRARY_OF_CONGRESS, ROOT / "data" / "recent-isbn-matches.json") if path.exists()]
    if reviewed_sources:
        books_by_name = defaultdict(list)
        for book_id, title, _, author, _ in rows:
            books_by_name[title, author].append(book_id)
        claims = defaultdict(set)
        for path in reviewed_sources:
            for title, author, value, _source in json.loads(path.read_text(encoding="utf-8")):
                book_ids = books_by_name[title, author]
                if len(book_ids) == 1 and (isbn := valid_isbn13(value)) and isbn not in identifiers:
                    claims[isbn].add(book_ids[0])
        for isbn, book_ids in sorted(claims.items()):
            if len(book_ids) == 1:
                editions[next(iter(book_ids))].append(isbn)
    owned_ids = {row[0] for row in db.execute("SELECT book_id FROM inventory")}
    memberships = {}
    for book_id, name in db.execute(
        "SELECT bl.book_id,l.name FROM book_lists bl JOIN lists l ON l.id=bl.list_id ORDER BY l.name"
    ):
        memberships.setdefault(book_id, []).append(name)

    books = []
    for book_id, title, normalized_title, author, normalized_author in rows:
        previous_isbn = isbns.get(book_id, "")
        book_isbns = editions.get(book_id, [])
        isbn = previous_isbn if previous_isbn in book_isbns else next(iter(book_isbns), "")
        list_names = memberships.get(book_id, [])
        stable_key = f"isbn:{previous_isbn}" if previous_isbn else f"book:{normalized_title}|{normalized_author}"
        books.append({
            "k": stable_key,
            "t": title,
            "a": author,
            "i": isbn or "",
            "isbns": list(dict.fromkeys([*local[book_id], *book_isbns])),
            "l": list_names,
            "o": book_id in owned_ids,
            "s": " ".join([normalized_title, normalized_author, " ".join(list_names).lower(), isbn or ""]),
        })

    payload = {"version": 1, "count": len(books), "books": books}
    OUTPUT.parent.mkdir(parents=True, exist_ok=True)
    OUTPUT.write_text(json.dumps(payload, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(f"Wrote {len(books)} books to {OUTPUT} ({OUTPUT.stat().st_size / 1024 / 1024:.1f} MiB)")
    db.close()


if __name__ == "__main__":
    main()
