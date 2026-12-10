// Small readers for the HUD's text files: the UTF-16 localisation file (resource/cstrike_english.txt)
// and the user's .cfg files. Sprites, hud.txt and .tga come from module B (src/formats/).

/** resource/<game>_english.txt (UTF-16 LE with BOM, or latin1): "key" "value" pairs, keys lower-cased. */
export function readLocalization(bytes: Uint8Array): Map<string, string> {
  let text: string;
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) text = new TextDecoder('utf-16le').decode(bytes.subarray(2));
  else if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) text = new TextDecoder('utf-16be').decode(bytes.subarray(2));
  else text = new TextDecoder('latin1').decode(bytes);
  const out = new Map<string, string>();
  const re = /"([^"\r\n]+)"[ \t]+"([^"]*)"/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) out.set(m[1].toLowerCase(), m[2].replace(/\r\n/g, '\n'));
  return out;
}

/** Console variables from .cfg files ("name" "value" or name value), later files override earlier. */
export function readCvars(texts: (string | null)[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const t of texts) {
    if (!t) continue;
    for (const raw of t.replace(/\r/g, '').split('\n')) {
      const line = raw.replace(/\/\/.*$/, '').trim();
      if (!line || /^(bind|unbind|alias|exec|echo)\b/i.test(line)) continue;
      const m = /^"?([A-Za-z_][\w.]*)"?\s+"?([^"]*)"?\s*;?$/.exec(line);
      if (m) out.set(m[1].toLowerCase(), m[2].trim());
    }
  }
  return out;
}
