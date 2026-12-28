"""Match uncovered web catalog books to Library of Congress MARC UTF-8 records."""

import argparse
import gzip
import json
import re
from collections import defaultdict
from pathlib import Path

from build_catalog_db import normalize_author, normalize_text
from build_web_catalog import OUTPUT, valid_isbn13


def fields(stream):
    while lead := stream.read(5):
        record = lead + stream.read(int(lead) - 5)
        if not record.endswith(b"\x1d"):
            raise ValueError("Truncated MARC record")
        start = int(record[12:17])
        result = defaultdict(list)
        for pos in range(24, start - 1, 12):
            tag = record[pos:pos + 3]
            if tag not in {b"010", b"020", b"100", b"245"}:
                continue
            length = int(record[pos + 3:pos + 7])
            offset = start + int(record[pos + 7:pos + 12])
            value = record[offset:offset + length - 1].decode("utf-8", errors="replace")
            result[tag].extend((s[0], s[1:].strip()) for s in value.split("\x1f")[1:] if s)
        yield result


def main(paths, output, variants=False, sample=False):
    books = json.loads(OUTPUT.read_text(encoding="utf-8"))["books"]
    candidates = defaultdict(set)
    base_titles = defaultdict(set)
    covered = {}
    for book in books:
        author = normalize_author(book["a"])
        if author:
            candidates[normalize_text(book["t"]), author].add((book["t"], book["a"]))
            base = normalize_text(book["t"].partition(":")[0])
            base_titles[base, author].add((book["t"], book["a"]))
        for value in book["isbns"]:
            if isbn := valid_isbn13(value):
                covered[isbn] = True
    missing = {(book["t"], book["a"]) for book in books if not book["isbns"]}
    matches = defaultdict(dict)
    evidence = {}
    for path in paths:
        with gzip.open(path, "rb") as stream:
            for record in fields(stream):
                numbers = [value for code, value in record[b"020"] if code == "a"]
                if not numbers:
                    continue
                authors = [value.rstrip(" ,./") for code, value in record[b"100"] if code == "a"]
                if len(authors) != 1:
                    continue
                title = " ".join(value for code, value in record[b"245"] if code in "abnp")
                key = normalize_text(title), normalize_author(authors[0])
                books_for_key = candidates.get(key, set())
                if variants and not books_for_key:
                    if any(code in "np" for code, _ in record[b"245"]):
                        continue
                    base = normalize_text(" ".join(value for code, value in record[b"245"] if code == "a"))
                    if len(base.split()) < 3:
                        continue
                    books_for_key = base_titles.get((base, key[1]), set())
                    if len(books_for_key) == 1:
                        local_title, _ = next(iter(books_for_key))
                        # Accept a subtitle on only one side. Distinct subtitles can indicate distinct books.
                        if key[0] == base or normalize_text(local_title) != base:
                            continue
                if len(books_for_key) != 1:
                    continue
                book = next(iter(books_for_key))
                lccn = next((value for code, value in record[b"010"] if code == "a"), "")
                if not lccn:
                    continue
                for number in numbers:
                    match = re.match(r"^([0-9Xx-]+)(?:\s|\(|$)", number)
                    if match and (isbn := valid_isbn13(match[1])) and isbn not in covered:
                        matches[isbn].setdefault(book, lccn)
                        if sample:
                            evidence[isbn] = title
        print(f"Scanned {path}", flush=True)
    rows = sorted([*book, isbn, lccn] for isbn, claims in matches.items() if len(claims) == 1
                  for book, lccn in claims.items() if book in missing)
    Path(output).write_text(json.dumps(rows, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    print(f"Matched {len({tuple(row[:2]) for row in rows})} books to {len(rows)} ISBNs")
    if sample:
        for title, author, isbn, lccn in rows[:25]:
            print(title, "|", evidence[isbn], "|", author, "|", isbn, "|", lccn)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", required=True)
    parser.add_argument("--variants", action="store_true")
    parser.add_argument("--sample", action="store_true")
    parser.add_argument("paths", nargs="+")
    args = parser.parse_args()
    main(args.paths, args.output, args.variants, args.sample)
