"""Match local books against Open Library editions and authors TSV gzip dumps."""
import argparse
import gzip
import json
import sqlite3
from collections import defaultdict
from contextlib import closing
from pathlib import Path

from build_catalog_db import normalize_author, normalize_text
from build_web_catalog import DATABASE, valid_isbn13


def records(path, partial=False):
    with gzip.open(path, "rb") as stream:
        while True:
            try:
                line = stream.readline()
            except EOFError:
                if partial:
                    return
                raise
            if not line:
                return
            if line.endswith(b"\n"):
                yield json.loads(line.split(b"\t", 4)[4])


def main(authors_path, editions_path, output, partial):
    with closing(sqlite3.connect(DATABASE)) as db:
        titles = defaultdict(dict)
        for title, author in db.execute("SELECT title,author FROM books"):
            if name := normalize_author(author):
                titles[normalize_text(title)][name] = (title, author)
    names = {name for authors in titles.values() for name in authors}
    authors = {}
    for record in records(authors_path, partial):
        if (name := normalize_author(record.get("name"))) in names:
            authors[record["key"]] = name
    print(f"Indexed {len(authors)} author records", flush=True)

    matches = defaultdict(dict)
    def editions():
        with gzip.open(editions_path, "rb") as stream:
            while True:
                try:
                    line = stream.readline()
                except EOFError:
                    if partial:
                        print("Reached the end of the partial editions download", flush=True)
                        return
                    raise
                if not line:
                    return
                if line.endswith(b"\n"):
                    yield line

    for index, line in enumerate(editions(), 1):
        if index % 5_000_000 == 0:
            print(f"Scanned {index:,} editions, matched {len(matches):,} books", flush=True)
        if b'"isbn_13"' not in line and b'"isbn_10"' not in line:
            continue
        edition = json.loads(line.split(b"\t", 4)[4])
        edition_authors = edition.get("authors") or []
        if len(edition_authors) != 1 or not isinstance(edition_authors[0], dict):
            continue
        author = authors.get(edition_authors[0].get("key"))
        if not author:
            continue
        title = normalize_text(edition.get("title"))
        book = titles.get(title, {}).get(author)
        if book:
            for field in ("isbn_13", "isbn_10"):
                for value in edition.get(field) or []:
                    if isbn := valid_isbn13(value):
                        matches[book].setdefault(isbn, edition["key"])
    rows = [[*book, isbn, edition] for book, isbns in sorted(matches.items())
            for isbn, edition in sorted(isbns.items())]
    Path(output).write_text(json.dumps(rows, ensure_ascii=False, indent=None) + "\n", encoding="utf-8")
    print(f"Matched {len(matches)} books with {len(rows)} ISBN claims")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("authors_path")
    parser.add_argument("editions_path")
    parser.add_argument("output")
    parser.add_argument("--partial", action="store_true", help="Accept a truncated editions download")
    main(**vars(parser.parse_args()))
