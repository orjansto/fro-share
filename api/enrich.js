// POST { commonName, varietyName, species?, location?, propagationType? }
// location: { city?, country? }  (country = ISO code e.g. "NO")
// propagationType: "seed" | "bulb" | "tuber" | "corm" | "cutting" | ... (defaults to "seed")
// Returns SeedPacketData JSON with growing info tailored to the grower's location and material type.
// The prompt lives here — callers cannot inject arbitrary instructions.

const GEMINI_BASE = "https://generativelanguage.googleapis.com/v1beta/models";
const MODELS = ["gemini-2.5-flash", "gemini-2.5-flash-lite"];

const COUNTRY_NAMES = {
  NO: "Norway",  SE: "Sweden",      DK: "Denmark",        FI: "Finland",
  DE: "Germany", GB: "United Kingdom", NL: "Netherlands", FR: "France",
  PL: "Poland",  CZ: "Czech Republic", AT: "Austria",     CH: "Switzerland",
  US: "United States", CA: "Canada", AU: "Australia",     NZ: "New Zealand",
};

function buildLocationStr(location) {
  if (!location) return "a temperate Northern European climate";
  const countryName = location.country
    ? (COUNTRY_NAMES[location.country.toUpperCase()] ?? location.country)
    : null;
  return [
    location.city,
    countryName,
  ].filter(Boolean).join(", ") || "a temperate Northern European climate";
}

export default async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
  if (req.method === "OPTIONS") return res.status(204).end();
  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) return res.status(500).json({ error: "Enrich API not configured on server" });

  const { commonName, varietyName, species, location, propagationType } = req.body ?? {};
  if (!commonName || !varietyName) {
    return res.status(400).json({ error: "Missing commonName or varietyName" });
  }

  const pt = (typeof propagationType === "string" && propagationType) ? propagationType : "seed";
  const isSeed = pt === "seed";
  const locationStr = buildLocationStr(location);

  const windowFields = isSeed
    ? (
      `  "germinationDaysMin": 7,\n` +
      `  "germinationDaysMax": 14,\n` +
      `  "sowDepthCm": 0.5,\n` +
      `  "sproutTempMinC": 18,\n` +
      `  "sproutTempMaxC": 24,\n` +
      `  "seedViabilityYears": 4,\n` +
      `  "directSow": false,\n` +
      `  "sowWindowIndoorStart": "2000-03-01",\n` +
      `  "sowWindowIndoorEnd": "2000-04-30",\n` +
      `  "sowWindowOutdoorStart": "2000-05-01",\n` +
      `  "sowWindowOutdoorEnd": "2000-06-15"\n`
    )
    : (
      `  "plantingWindowStart": "2000-09-01",\n` +
      `  "plantingWindowEnd": "2000-11-30",\n` +
      `  "plantingDepthCm": 10,\n` +
      `  "storageTempC": 5,\n` +
      `  "storageLifeDays": 90,\n` +
      `  "establishmentDays": 21\n`
    );

  const prompt =
    `You are a gardening knowledge base. For the plant variety described below, provide typical growing information tailored to the grower's local climate.\n\n` +
    `Plant: ${commonName}\n` +
    `Variety: ${varietyName}\n` +
    (species ? `Species: ${species}\n` : "") +
    `Material type: ${pt}\n` +
    `Grower location: ${locationStr}\n\n` +
    `Return ONLY a JSON object — no markdown, no explanation. Use this schema (omit fields you are not confident about):\n` +
    `{\n` +
    `  "species": "Latin name",\n` +
    `  "category": "vegetable|herb|ornamental|fruit|grain",\n` +
    `  "lifecycle": "annual|biennial|perennial",\n` +
    `  "daysToMaturity": 75,\n` +
    `  "spacingCm": 45,\n` +
    `  "rowSpacingCm": 60,\n` +
    `  "heightMinCm": 30,\n` +
    `  "heightMaxCm": 60,\n` +
    `  "sunExposure": "full_sun | part_sun | shade",\n` +
    windowFields +
    `}\n\n` +
    `Rules:\n` +
    `- All window dates: always use year 2000. Adjust windows for the grower's latitude and last frost date.\n` +
    `- Only include fields you are confident about for this specific variety and material type.\n` +
    `- For ${pt} material, focus on the ${isSeed ? "sowing" : "planting"} window appropriate for this type.\n` +
    `- heightMinCm / heightMaxCm: mature plant height in cm. Use a range when typical; equal values for a single height.\n` +
    `- sunExposure: "full_sun" (6+ hours direct sun), "part_sun" (3–6 hours), "shade" (<3 hours).`;

  const body = {
    contents: [{ parts: [{ text: prompt }] }],
    generationConfig: { responseMimeType: "application/json", temperature: 0.1 },
  };

  let lastStatus = 502;
  for (const model of MODELS) {
    let upstream;
    try {
      upstream = await fetch(`${GEMINI_BASE}/${model}:generateContent`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
        body: JSON.stringify(body),
      });
    } catch (err) {
      console.error(`${model}: network error: ${err.message}`);
      continue;
    }

    if (!upstream.ok) {
      console.error(`${model}: ${upstream.status}: ${await upstream.text().catch(() => "")}`);
      lastStatus = upstream.status === 429 ? 429 : 502;
      if ([404, 429, 500, 503].includes(upstream.status)) continue;
      return res.status(lastStatus).json({ error: "Lookup failed" });
    }

    const json = await upstream.json();
    const text = json?.candidates?.[0]?.content?.parts?.[0]?.text ?? "";
    if (!text) return res.status(502).json({ error: "Empty response from Gemini" });

    try {
      return res.status(200).json(JSON.parse(text));
    } catch {
      return res.status(502).json({ error: "Could not parse Gemini response" });
    }
  }

  return res.status(lastStatus).json({ error: "All models unavailable" });
}
