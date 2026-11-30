"""分別デモの配信と、Gemini への検索語の言い換え。"""

import json
import os
import urllib.error
import urllib.request
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parent
PORT = 8765
MODELS = ("gemini-3.5-flash-lite", "gemini-3.1-flash-lite", "gemini-2.5-flash-lite")
CACHE = {}
WORKING_MODEL = {"name": MODELS[0]}

SYSTEM = (
    "あなたは検索語の言い換え係です。"
    "ごみの分別区分や出し方は答えません。"
    "日本の自治体のごみ分別表に出てきそうな品目名だけを返します。"
)


def load_key():
    for name in ("GEMINI_API_KEY", "GOOGLE_API_KEY"):
        value = os.environ.get(name, "").strip()
        if value:
            return value
    env_path = ROOT / ".env"
    if not env_path.exists():
        return ""
    for line in env_path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        name, value = line.split("=", 1)
        if name.strip() in ("GEMINI_API_KEY", "GOOGLE_API_KEY"):
            return value.strip().strip('"').strip("'")
    return ""


def clean_terms(query, raw_terms):
    terms = []
    seen = set()
    own = query.strip()
    for item in raw_terms:
        if not isinstance(item, str):
            continue
        term = " ".join(item.split()).strip("「」『』")
        if not term or term == own or len(term) > 24:
            continue
        if term in seen:
            continue
        seen.add(term)
        terms.append(term)
        if len(terms) == 4:
            break
    return terms


def parse_terms(text):
    text = text.strip()
    if text.startswith("```"):
        text = text.strip("`")
        text = text.split("\n", 1)[-1]
    data = json.loads(text)
    if isinstance(data, dict):
        return data.get("terms") or []
    return []


def call_model(model, key, query):
    url = (
        "https://generativelanguage.googleapis.com/v1beta/models/"
        f"{model}:generateContent"
    )
    payload = {
        "systemInstruction": {"parts": [{"text": SYSTEM}]},
        "contents": [
            {
                "role": "user",
                "parts": [
                    {
                        "text": (
                            "次の入力を、ごみ分別表の品目名としてありそうな言葉に言い換えてください。"
                            "最大4語。入力そのものと同じ語は含めない。"
                            f"\n入力: {query}"
                        )
                    }
                ],
            }
        ],
        "generationConfig": {
            "temperature": 0.2,
            "maxOutputTokens": 200,
            "responseMimeType": "application/json",
            "responseSchema": {
                "type": "OBJECT",
                "properties": {
                    "terms": {"type": "ARRAY", "items": {"type": "STRING"}}
                },
                "required": ["terms"],
            },
        },
    }
    request = urllib.request.Request(
        url,
        data=json.dumps(payload).encode("utf-8"),
        headers={
            "Content-Type": "application/json",
            "x-goog-api-key": key,
        },
        method="POST",
    )
    with urllib.request.urlopen(request, timeout=20) as response:
        body = json.loads(response.read().decode("utf-8"))
    parts = body["candidates"][0]["content"]["parts"]
    texts = [part.get("text", "") for part in parts if part.get("text")]
    for text in reversed(texts):
        try:
            return clean_terms(query, parse_terms(text))
        except json.JSONDecodeError:
            continue
    raise ValueError("jsonの返答がありません")


def expand(query):
    key = load_key()
    if not key:
        return {"terms": [], "error": "no_key"}
    if query in CACHE:
        return {"terms": CACHE[query]}
    models = (WORKING_MODEL["name"],) + tuple(m for m in MODELS if m != WORKING_MODEL["name"])
    last_error = "api_error"
    for model in models:
        try:
            terms = call_model(model, key, query)
            WORKING_MODEL["name"] = model
            CACHE[query] = terms
            return {"terms": terms}
        except urllib.error.HTTPError as error:
            detail = error.read().decode("utf-8", "replace")
            if error.code == 402:
                last_error = "no_credit"
            elif error.code == 404:
                last_error = "model_error"
            else:
                last_error = "api_error"
            print(f"Gemini {model} HTTP {error.code}: {detail[:180]}", flush=True)
            if error.code not in (404, 400):
                break
        except Exception as error:
            last_error = "api_error"
            print(f"Gemini {model}: {error}")
            break
    return {"terms": [], "error": last_error}


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(ROOT), **kwargs)

    def end_headers(self):
        if self.path.startswith("/api/"):
            self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def do_POST(self):
        if self.path.split("?", 1)[0] != "/api/expand":
            self.send_error(404)
            return
        length = int(self.headers.get("Content-Length", "0"))
        if length > 2000:
            self.send_error(413)
            return
        try:
            payload = json.loads(self.rfile.read(length).decode("utf-8"))
            query = str(payload.get("query", "")).strip()
        except (UnicodeDecodeError, json.JSONDecodeError):
            self.send_error(400)
            return
        if not query or len(query) > 40:
            result = {"terms": [], "error": "bad_query"}
        else:
            result = expand(query)
        body = json.dumps(result, ensure_ascii=False).encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


def main():
    server = ThreadingHTTPServer(("127.0.0.1", PORT), Handler)
    state = "鍵あり" if load_key() else "鍵なし（.env の GEMINI_API_KEY）"
    print(f"http://127.0.0.1:{PORT}/  Gemini: {state}")
    server.serve_forever()


if __name__ == "__main__":
    main()
