// Common HTML5 named character references used across documentation and web prose.
// Numeric decimal (&#123;) and hexadecimal (&#x1F;) entities are decoded algorithmically below.
const COMMON_ENTITIES: Readonly<Record<string, string>> = Object.freeze({
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  copy: "\u00A9",
  reg: "\u00AE",
  trade: "\u2122",
  hellip: "\u2026",
  mdash: "\u2014",
  ndash: "\u2013",
  lsquo: "\u2018",
  rsquo: "\u2019",
  ldquo: "\u201C",
  rdquo: "\u201D",
  laquo: "\u00AB",
  raquo: "\u00BB",
  bull: "\u2022",
  middot: "\u00B7",
  deg: "\u00B0",
  plusmn: "\u00B1",
  times: "\u00D7",
  divide: "\u00F7",
  euro: "\u20AC",
  pound: "\u00A3",
  yen: "\u00A5",
  cent: "\u00A2",
  sect: "\u00A7",
  para: "\u00B6",
  larr: "\u2190",
  uarr: "\u2191",
  rarr: "\u2192",
  darr: "\u2193",
  harr: "\u2194",
  ne: "\u2260",
  le: "\u2264",
  ge: "\u2265",
  infin: "\u221E",
  minus: "\u2212",
  frac12: "\u00BD",
  frac14: "\u00BC",
  frac34: "\u00BE",
  ensp: " ",
  emsp: " ",
  thinsp: " ",
  zwj: "",
  zwnj: "",
  shy: "",
  eacute: "\u00E9",
  egrave: "\u00E8",
  ecirc: "\u00EA",
  aacute: "\u00E1",
  agrave: "\u00E0",
  acirc: "\u00E2",
  auml: "\u00E4",
  ouml: "\u00F6",
  uuml: "\u00FC",
  ccedil: "\u00E7",
  ntilde: "\u00F1",
  szlig: "\u00DF",
  Eacute: "\u00C9",
  Auml: "\u00C4",
  Ouml: "\u00D6",
  Uuml: "\u00DC",
  Ccedil: "\u00C7",
  Ntilde: "\u00D1",
});

const ENTITY_RE = /&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z][a-zA-Z0-9]+);/g;

function decodeNumericCodePoint(value: number): string | null {
  if (!Number.isInteger(value) || value < 0 || value > 0x10ffff) {
    return null;
  }
  // Reject UTF-16 surrogates.
  if (value >= 0xd800 && value <= 0xdfff) {
    return null;
  }
  try {
    return String.fromCodePoint(value);
  } catch {
    return null;
  }
}

export function decodeHtmlEntities(input: string): string {
  if (!input.includes("&")) return input;
  return input.replace(ENTITY_RE, (full, body: string) => {
    if (body.startsWith("#x") || body.startsWith("#X")) {
      const code = Number.parseInt(body.slice(2), 16);
      return decodeNumericCodePoint(code) ?? full;
    }
    if (body.startsWith("#")) {
      const code = Number.parseInt(body.slice(1), 10);
      return decodeNumericCodePoint(code) ?? full;
    }
    const mapped = COMMON_ENTITIES[body];
    if (mapped !== undefined) return mapped;
    const lowerMapped = COMMON_ENTITIES[body.toLowerCase()];
    return lowerMapped !== undefined ? lowerMapped : full;
  });
}
