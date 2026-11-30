const MODELS = ["gemini-3.5-flash-lite", "gemini-3.8-flash"];
const ALLOWED = new Set([
  "https://2025ldb.github.io",
  "http://127.0.0.1:8765",
  "http://localhost:8765",
]);
const SYSTEM =
  "あなたは検索語の言い換え係です。ごみの分別区分や出し方は答えません。日本の自治体のごみ分別表に出てきそうな品目名だけを返します。";

function cors(origin) {
  const allow = ALLOWED.has(origin) ? origin : "https://2025ldb.github.io";
  return {
    "Access-Control-Allow-Origin": allow,
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Access-Control-Max-Age": "86400",
    "Cache-Control": "no-store",
  };
}

function json(data, origin, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", ...cors(origin) },
  });
}

function cleanTerms(query, raw) {
  const own = query.trim();
  const seen = new Set();
  const terms = [];
  for (const item of raw || []) {
    if (typeof item !== "string") continue;
    const term = item.replace(/\s+/g, " ").replace(/[「」『』]/g, "").trim();
    if (!term || term === own || term.length > 24 || seen.has(term)) continue;
    seen.add(term);
    terms.push(term);
    if (terms.length === 4) break;
  }
  return terms;
}

function parseTerms(text) {
  let body = (text || "").trim();
  if (body.startsWith("```")) {
    body = body.replace(/^```(?:json)?/i, "").replace(/```$/, "").trim();
  }
  const data = JSON.parse(body);
  return Array.isArray(data?.terms) ? data.terms : [];
}

async function callModel(model, key, query) {
  const response = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": key,
      },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: SYSTEM }] },
        contents: [
          {
            role: "user",
            parts: [
              {
                text:
                  "次の入力を、ごみ分別表の品目名としてありそうな言葉に言い換えてください。最大4語。入力そのものと同じ語は含めない。\n入力: " +
                  query,
              },
            ],
          },
        ],
        generationConfig: {
          temperature: 0.2,
          maxOutputTokens: 200,
          responseMimeType: "application/json",
          responseSchema: {
            type: "OBJECT",
            properties: { terms: { type: "ARRAY", items: { type: "STRING" } } },
            required: ["terms"],
          },
        },
      }),
    },
  );
  if (!response.ok) {
    const error = new Error("gemini");
    error.status = response.status;
    throw error;
  }
  const body = await response.json();
  const parts = body.candidates?.[0]?.content?.parts || [];
  const texts = parts.map((part) => part.text).filter(Boolean);
  for (let i = texts.length - 1; i >= 0; i -= 1) {
    try {
      return cleanTerms(query, parseTerms(texts[i]));
    } catch {
      continue;
    }
  }
  throw new Error("json");
}

async function expand(query, key) {
  let lastError = "api_error";
  for (const model of MODELS) {
    try {
      return { terms: await callModel(model, key, query) };
    } catch (error) {
      if (error.status === 402) lastError = "no_credit";
      else if (error.status === 404) lastError = "model_error";
      else lastError = "api_error";
      if (error.status === 401 || error.status === 403) break;
    }
  }
  return { terms: [], error: lastError };
}

export default {
  async fetch(request, env) {
    const origin = request.headers.get("Origin") || "";
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: cors(origin) });
    }
    if (request.method !== "POST") {
      return json({ terms: [], error: "bad_query" }, origin, 405);
    }
    const key = env.GEMINI_API_KEY || "";
    if (!key) return json({ terms: [], error: "no_key" }, origin);
    let query = "";
    try {
      const payload = await request.json();
      query = String(payload.query || "").trim();
    } catch {
      return json({ terms: [], error: "bad_query" }, origin);
    }
    if (!query || query.length > 40) {
      return json({ terms: [], error: "bad_query" }, origin);
    }
    return json(await expand(query, key), origin);
  },
};
