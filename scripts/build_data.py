"""さつま町公式サイトのごみ分別表を JSON にする。"""

import json
import re
import urllib.request
from html.parser import HTMLParser
from pathlib import Path

PAGES = [
    ("190", "https://www.satsuma-net.jp/soshiki/yakuba/1006/1/gomidashi_kensaku/190.html"),
    ("192", "https://www.satsuma-net.jp/soshiki/yakuba/1006/1/gomidashi_kensaku/192.html"),
    ("195", "https://www.satsuma-net.jp/soshiki/yakuba/1006/1/gomidashi_kensaku/195.html"),
    ("236", "https://www.satsuma-net.jp/soshiki/yakuba/1006/1/gomidashi_kensaku/236.html"),
    ("194", "https://www.satsuma-net.jp/soshiki/yakuba/1006/1/gomidashi_kensaku/194.html"),
    ("191", "https://www.satsuma-net.jp/soshiki/yakuba/1006/1/gomidashi_kensaku/191.html"),
    ("193", "https://www.satsuma-net.jp/soshiki/yakuba/1006/1/gomidashi_kensaku/193.html"),
    ("237", "https://www.satsuma-net.jp/soshiki/yakuba/1006/1/gomidashi_kensaku/237.html"),
]

INDEX = "https://www.satsuma-net.jp/soshiki/yakuba/1006/1/gomidashi_kensaku/241.html"

# 長い表記を先に試す
LABELS = [
    ("受入れできない", "受け入れできない"),
    ("受け入れできない", "受け入れできない"),
    ("不燃・粗大ごみ", "不燃・粗大ごみ"),
    ("直接持ち込む", "直接持ち込み"),
    ("直接持ち込み", "直接持ち込み"),
    ("燃やせるごみ", "燃やせるごみ"),
    ("資源ごみ", "資源ごみ"),
    ("生ごみ", "生ごみ"),
]

VOID_TAGS = {"br", "img", "hr", "input", "meta", "link", "wbr"}


def clean(text: str) -> str:
    text = text.replace("\xa0", " ").replace("\u3000", " ")
    lines = [re.sub(r"[ \t]+", " ", line).strip() for line in text.split("\n")]
    return "\n".join(line for line in lines if line)


def split_categories(raw: str) -> list[str]:
    text = raw.replace("資源・燃やせるごみ", "資源ごみ燃やせるごみ")
    found: list[str] = []
    i = 0
    while i < len(text):
        matched = False
        for src, dest in LABELS:
            if text.startswith(src, i):
                if dest not in found:
                    found.append(dest)
                i += len(src)
                matched = True
                break
        if not matched:
            i += 1
    if found:
        return found
    if "素材によって" in raw:
        return ["素材による"]
    if not raw.strip():
        return ["記載なし"]
    return ["要確認"]


class PageParser(HTMLParser):
    def __init__(self, page_url: str):
        super().__init__(convert_charrefs=True)
        self.page_url = page_url
        self.depth = 0
        self.capturing = False
        self.in_h2 = False
        self.h2_parts: list[str] = []
        self.kana = ""
        self.in_row = False
        self.row: list[str] = []
        self.cell: list[str] | None = None
        self.items: list[dict] = []

    def handle_starttag(self, tag, attrs):
        attr = dict(attrs)
        if attr.get("id") == "contents-in":
            self.capturing = True
            self.depth = 0
        if not self.capturing:
            return
        if tag not in VOID_TAGS:
            self.depth += 1
        if tag == "h2":
            self.in_h2 = True
            self.h2_parts = []
        if tag == "tr":
            self.in_row = True
            self.row = []
        if tag in ("td", "th") and self.in_row:
            self.cell = []
        if tag == "br" and self.cell is not None:
            self.cell.append("\n")

    def handle_endtag(self, tag):
        if not self.capturing:
            return
        if tag == "h2" and self.in_h2:
            text = clean("".join(self.h2_parts))
            if text:
                self.kana = text
            self.in_h2 = False
        if tag in ("td", "th") and self.cell is not None:
            self.row.append(clean("".join(self.cell)))
            self.cell = None
        if tag == "tr" and self.in_row:
            self.in_row = False
            self._commit_row()
        if tag not in VOID_TAGS:
            self.depth -= 1
            if self.depth <= 0:
                self.capturing = False

    def handle_data(self, data):
        if not self.capturing:
            return
        if self.cell is not None:
            self.cell.append(data)
        elif self.in_h2:
            self.h2_parts.append(data)

    def _commit_row(self):
        if len(self.row) < 2:
            return
        name, category_raw = self.row[0], self.row[1]
        note = self.row[2] if len(self.row) > 2 else ""
        if not name or name == "品目":
            return
        self.items.append(
            {
                "name": name,
                "kana": self.kana,
                "categories": split_categories(category_raw),
                "note": note,
                "page": self.page_url,
            }
        )


def fetch(url: str) -> str:
    request = urllib.request.Request(url, headers={"User-Agent": "satsuma-gomi-demo/1.0"})
    with urllib.request.urlopen(request, timeout=40) as response:
        return response.read().decode("utf-8", "replace")


def main():
    items: list[dict] = []
    for _page_id, url in PAGES:
        parser = PageParser(url)
        parser.feed(fetch(url))
        items.extend(parser.items)
        print(f"{url} -> {len(parser.items)}")

    payload = {
        "source": INDEX,
        "sourceUpdated": "2023-03-22",
        "fetched": "2026-11-30",
        "count": len(items),
        "items": items,
    }
    out = Path(__file__).resolve().parents[1] / "data" / "items.json"
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"wrote {out} ({len(items)} items)")


if __name__ == "__main__":
    main()
