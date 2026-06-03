// ════════════════════════════════════════════════════════════════
//  ComEx IA · Backend de análisis con IA (Netlify Function) — GROQ
//  Gratis dentro del free tier de Groq. La API de Groq es compatible
//  con el formato de OpenAI. La API key vive SOLO acá (env var),
//  nunca en el navegador. Ruta pública: /.netlify/functions/analyze
// ════════════════════════════════════════════════════════════════

// Modelo de Groq. Opciones de producción (free tier):
//   "llama-3.3-70b-versatile"  -> mejor calidad (1.000 pedidos/día)   [DEFAULT]
//   "llama-3.1-8b-instant"     -> más rápido y mucho más cupo (14.400/día), menor calidad
//   "openai/gpt-oss-120b"      -> alternativa nueva, fuerte en razonamiento
const MODEL = "llama-3.3-70b-versatile";

const SYS = `Sos un auditor de comercio exterior especializado en importaciones argentinas (Código Aduanero art. 972, Incoterms 2020, normativa ARCA/DGA).
Te paso el TEXTO crudo de uno o varios documentos (puede incluir una factura comercial y/o un Bill of Lading / documento de transporte).
Tu tarea: extraer todos los datos que encuentres y detectar faltantes e incoherencias.

Devolvé EXCLUSIVAMENTE un objeto JSON válido (sin texto adicional, sin markdown) con esta forma exacta:
{
  "factura": {
    "n_factura": "", "fecha": "", "vendedor": "", "comprador": "",
    "incoterm": "", "moneda": "", "importe_total": "", "ncm_hs": "",
    "origen": "", "descripcion": ""
  },
  "bl": {
    "bl_no": "", "buque": "", "puerto_carga": "", "puerto_descarga": "",
    "consignee": "", "cuit": "", "contenedor": "", "precinto": "",
    "bultos": "", "peso_bruto": "", "peso_neto": "", "cbm": "", "flete": ""
  },
  "faltantes": [],
  "alertas": [],
  "status": "APROBADO",
  "resumen": ""
}

Reglas:
- Si un dato no aparece, dejá la cadena vacía "" (no inventes).
- "flete": "PREPAID" o "COLLECT" si se puede inferir; si no, "".
- "faltantes": campos obligatorios que NO están (factura: vendedor, comprador, n_factura, fecha, incoterm, moneda, descripcion, NCM, origen; BL: bl_no, buque, puerto_carga, puerto_descarga, consignee, contenedor, peso_bruto, bultos, flete).
- "alertas": incoherencias graves: Incoterm FOB/EXW/FCA/FAS con flete PREPAID (o CFR/CIF/CPT/CIP/DAP/DDP con COLLECT); peso bruto menor al neto; el documento dice COPY / NON-NEGOTIABLE / DUPLICADO (la aduana exige original); Incoterm CIF/CIP sin mención de seguro; CUIT con cantidad de dígitos inválida.
- "status": "RECHAZADO" si hay alertas críticas; "PENDIENTE DE DATOS" si faltan obligatorios; "APROBADO" si está completo y coherente.
- "resumen": 1 o 2 frases en español.
- Respondé en español. SOLO el JSON.`;

function withCORS(resp) {
  resp.headers.set("Access-Control-Allow-Origin", "*");
  resp.headers.set("Access-Control-Allow-Headers", "Content-Type");
  resp.headers.set("Access-Control-Allow-Methods", "POST, OPTIONS");
  return resp;
}
function jsonResp(obj, status = 200) {
  return withCORS(new Response(JSON.stringify(obj), { status, headers: { "Content-Type": "application/json" } }));
}

export default async (req) => {
  if (req.method === "OPTIONS") return withCORS(new Response("", { status: 204 }));
  if (req.method !== "POST") return jsonResp({ error: "Método no permitido" }, 405);

  const key = process.env.GROQ_API_KEY;
  if (!key) return jsonResp({ error: "Falta la variable GROQ_API_KEY en Netlify (Site configuration → Environment variables)." }, 500);

  let body;
  try { body = await req.json(); } catch { return jsonResp({ error: "Cuerpo JSON inválido" }, 400); }
  const text = String(body.text || "").slice(0, 60000);
  const notas = String(body.notas || "").slice(0, 2000);
  if (!text.trim()) return jsonResp({ error: "No se recibió texto para analizar" }, 400);

  const userMsg = `DOCUMENTO(S):\n${text}\n\nNOTAS DEL OPERADOR: ${notas || "(ninguna)"}\n\nDevolvé el JSON solicitado.`;

  let r;
  try {
    r = await fetch("https://api.groq.com/openai/v1/chat/completions", {
      method: "POST",
      headers: {
        "Authorization": "Bearer " + key,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        model: MODEL,
        temperature: 0.1,
        max_tokens: 1500,
        response_format: { type: "json_object" },
        messages: [
          { role: "system", content: SYS },
          { role: "user", content: userMsg }
        ]
      })
    });
  } catch (e) {
    return jsonResp({ error: "No se pudo contactar a Groq: " + e.message }, 502);
  }

  if (!r.ok) {
    const t = await r.text();
    return jsonResp({ error: "Error de Groq (" + r.status + "): " + t.slice(0, 300) }, 502);
  }

  const data = await r.json();
  let out = ((data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content) || "").trim();
  out = out.replace(/^```json\s*/i, "").replace(/^```\s*/, "").replace(/```$/, "").trim();

  let parsed;
  try { parsed = JSON.parse(out); }
  catch {
    parsed = { factura: {}, bl: {}, faltantes: [], alertas: ["El modelo no devolvió JSON válido; revisar manualmente."], status: "PENDIENTE DE DATOS", resumen: out.slice(0, 300) };
  }
  return jsonResp(parsed);
};
