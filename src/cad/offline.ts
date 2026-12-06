/**
 * Erstellen und Nachbearbeiten von Modellen – komplett offline
 * (eingebaute Vorlagen + Maßerkennung). Keine KI, keine Schlüssel.
 */
import { applyMeasures, matchTemplate, parseMeasuresFromText, type Measures } from './templates';
import type { ModelDef, Value } from './types';
import { defaultValues } from './validate';

export interface GenResult {
  model: ModelDef;
  values: Record<string, Value>;
  via: string;
  note?: string;
}

export function offlineGenerate(text: string, measures: Measures): GenResult {
  const tpl = matchTemplate(text);
  const model: ModelDef = { ...structuredClone(tpl.model), prompt: text };
  const values = applyMeasures(model, defaultValues(model), measures);
  const t = text.match(/["„“»]([^"“”«]{1,60})["“”«]/);
  const tp = model.params.find((p) => p.type === 'text');
  if (t && tp) values[tp.key] = t[1];
  return { model, values, via: `Vorlage „${tpl.name}“` };
}

/** Modell aus Text: passende Vorlage wählen und alle genannten Maße übernehmen. */
export function generateFromText(text: string, manual: Measures): GenResult {
  const measures: Measures = { ...parseMeasuresFromText(text) };
  for (const [k, v] of Object.entries(manual)) if (v !== undefined) (measures as Record<string, number>)[k] = v;
  return offlineGenerate(text, measures);
}

export function applyTextEdits(model: ModelDef, values: Record<string, Value>, instruction: string): { values: Record<string, Value>; changed: string[] } | null {
  const s = instruction.toLowerCase();
  const out = { ...values };
  const changed: string[] = [];
  const num = (x: string) => parseFloat(x.replace(',', '.'));
  for (const p of model.params) {
    const names = [p.label.toLowerCase().replace(/\s*\(.*?\)\s*/g, '').trim(), p.key.toLowerCase()].filter((n) => n.length >= 2);
    for (const n of names) {
      const esc = n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      if (p.type === 'number' || p.type === 'select') {
        const m = s.match(new RegExp(`${esc}\\s*(?:auf|=|:|von|mit)?\\s*(-?\\d+(?:[.,]\\d+)?)`));
        if (m) {
          let v = num(m[1]);
          if (p.min !== undefined) v = Math.max(p.min, v);
          if (p.max !== undefined && v > p.max) p.max = v;
          out[p.key] = v;
          changed.push(`${p.label} = ${v}`);
          break;
        }
      } else if (p.type === 'bool') {
        if (new RegExp(`(ohne|kein[e]?|aus)\\s+${esc}|${esc}\\s+aus`).test(s)) {
          out[p.key] = false;
          changed.push(`${p.label} aus`);
          break;
        }
        if (new RegExp(`(mit|an)\\s+${esc}|${esc}\\s+an`).test(s)) {
          out[p.key] = true;
          changed.push(`${p.label} an`);
          break;
        }
      }
    }
  }
  const t = instruction.match(/["„“»]([^"“”«]{1,60})["“”«]/);
  const tp = model.params.find((p) => p.type === 'text');
  if (t && tp) {
    out[tp.key] = t[1];
    changed.push(`${tp.label} = „${t[1]}“`);
  }
  if (!changed.length) {
    const ms = parseMeasuresFromText(instruction);
    if (Object.values(ms).some((v) => v !== undefined)) {
      const before = JSON.stringify(out);
      const applied = applyMeasures(model, out, ms);
      if (JSON.stringify(applied) !== before) return { values: applied, changed: ['Maße übernommen'] };
    }
    return null;
  }
  return { values: out, changed };
}

/** Änderung eines bestehenden Modells per Text (Maße, Schalter, Beschriftung). */
export function refineModel(
  model: ModelDef,
  values: Record<string, Value>,
  instruction: string,
): { model?: ModelDef; values: Record<string, Value>; via: string; changed?: string[] } {
  const local = applyTextEdits(model, values, instruction);
  if (local) return { values: local.values, via: 'lokal', changed: local.changed };
  throw new Error('Per Text lassen sich Maße, Schalter und Beschriftung ändern (z. B. „Länge 150“, „ohne Senkkopf“, „Text "Garage"“). Für andere Formen eine andere Vorlage wählen oder frei bauen.');
}
