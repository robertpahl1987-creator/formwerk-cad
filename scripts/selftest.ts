/**
 * Selbsttest mit der echten Geometrie-Bibliothek (läuft in GitHub Actions):
 * baut alle Vorlagen (mit/ohne Fasen, Mehrfarben, Farbzonen, Aufteilung mit
 * allen Verbindungsarten) und prüft jedes Teil auf Wasserdichtigkeit.
 */
import { buildParts } from '../src/cad/build';
import { DEFAULT_SPLIT, type JointType } from '../src/cad/split';
import { TEMPLATES } from '../src/cad/templates';
import { defaultValues } from '../src/cad/validate';
import type { ModelDef, Value } from '../src/cad/types';
import { analyzeMesh, meshFromPolygons, mergeMeshes, rotateMesh, suppressSupportedOverhangs } from '../src/mesh/mesh';
import { photoModel } from '../src/photo/photoModel';
import { pinsModel, planJoints, DEFAULT_ASM_JOINTS, type AsmItem } from '../src/cad/assembly';
import { parseMeshBuffer, registerImported, meshToJson, meshFromJson } from '../src/mesh/importMesh';
import { stlBinary } from '../src/mesh/export';
import { runPipeline } from '../src/state/pipeline';
import { DEFAULT_HOLLOW } from '../src/cad/build';
import { PROFILES } from '../src/mesh/mesh';
import { optimizePrint } from '../src/mesh/optimize';
import { makeShareLink, readShareHash } from '../src/platform/share';
import { earPoints } from '../src/mesh/ears';
import { adaptiveRanges, mergeRanges, layerCount } from '../src/mesh/adaptive';
import { layOnFace } from '../src/state/slicerTools';
import { threeMf } from '../src/mesh/export';
import JSZip from 'jszip';
import { supportColumns } from '../src/mesh/supports';
import { packPlates } from '../src/state/plateJob';
import { lithoSoup, DEFAULT_LITHO } from '../src/photo/litho';
import { weldTriangles } from '../src/mesh/importMesh';
import { parseMeasuresFromText, applyMeasures, matchTemplate } from '../src/cad/templates';
import { freeToModel, newPart, PRESETS, type FreePart } from '../src/cad/free';

let fails = 0;
let checks = 0;
function check(
  label: string,
  model: ModelDef,
  values: Record<string, Value>,
  opts: Parameters<typeof buildParts>[3] = { rx: 0, ry: 0 },
  zones?: Parameters<typeof buildParts>[4],
  split?: Parameters<typeof buildParts>[5],
  fase = true,
  hollow?: Parameters<typeof buildParts>[6],
) {
  const t0 = Date.now();
  try {
    const out = buildParts(model, values, { tol: 0.2, fase }, opts, zones, split, hollow);
    const groups = out.pieces ? out.pieces.map((p) => ({ label: p.label, parts: p.parts })) : [{ label: 'Modell', parts: out.parts }];
    for (const g of groups)
      for (const p of g.parts) {
        checks++;
        const s = analyzeMesh(meshFromPolygons(p.polys));
        const okk = s.manifold && s.volume > 0;
        if (!okk) {
          fails++;
          // Diagnose: erste Fehlkanten mit Koordinaten
          const m = meshFromPolygons(p.polys);
          const n = m.pos.length / 3;
          const dir = new Map<number, number>();
          for (let t = 0; t < m.tri.length; t += 3) for (let e = 0; e < 3; e++) { const k = m.tri[t + e] * n + m.tri[t + ((e + 1) % 3)]; dir.set(k, (dir.get(k) ?? 0) + 1); }
          let shown = 0;
          for (const [k, c] of dir) {
            const a = Math.floor(k / n), b = k % n;
            if (c > 1 || !dir.has(b * n + a)) {
              const P = (i: number) => `(${[0, 1, 2].map((j) => m.pos[3 * i + j].toFixed(3)).join(',')})`;
              console.log(`     Kante ${P(a)}→${P(b)} ×${c}, Gegenrichtung ×${dir.get(b * n + a) ?? 0}`);
              if (++shown >= 4) break;
            }
          }
        }
        console.log(`${okk ? '✓' : '✗'} ${label} › ${g.label} › ${p.name} (Slot ${p.slot}): ${s.triangles} Dreiecke, ${s.volume.toFixed(1)} mm³, offen ${s.openEdges}, nicht-manifold ${s.nonManifoldEdges}`);
      }
    if (!out.pieces && out.parts.length > 1) {
      const ps = out.parts.map((p) => {
        const m = meshFromPolygons(p.polys);
        return { mesh: m, stats: analyzeMesh(m, 45, 0) };
      });
      const before = ps.reduce((a, p) => a + p.stats.overhangArea, 0);
      suppressSupportedOverhangs(ps);
      const after = ps.reduce((a, p) => a + p.stats.overhangArea, 0);
      console.log(`   Überhänge mehrteilig: ${(before / 100).toFixed(2)} → ${(after / 100).toFixed(2)} cm² (aufliegende Flächen ausgenommen)`);
    }
    if (out.hollowNote) console.log(`   Hinweis: ${out.hollowNote}`);
    if (out.splitReport) console.log(`   Aufteilung: ${out.splitReport.counts.join('×')}, ${out.splitReport.joints} Verbinder ${out.splitReport.warnings.join(' | ')}`);
    console.log(`   (${Date.now() - t0} ms)`);
  } catch (e) {
    fails++;
    console.log(`✗ ${label}: FEHLER ${(e as Error).message} ${((e as Error).stack ?? '').split('\n').slice(1, 5).join(' | ')}`);
  }
}

for (const t of TEMPLATES) {
  const v = defaultValues(t.model);
  check(`${t.id} (Fasen an)`, t.model, v);
  check(`${t.id} (Fasen aus)`, t.model, v, undefined, undefined, undefined, false);
}
// In einem Stück gedruckte Gelenke: Teile dürfen sich nicht berühren (sonst verschmolzen)
for (const [id, want] of [['scharnier', () => 2], ['kugelgelenk', () => 2], ['flexifisch', (v: Record<string, unknown>) => Number(v.n)]] as const) {
  checks++;
  const tm = TEMPLATES.find((t) => t.id === id)!.model;
  const v = defaultValues(tm);
  const st = analyzeMesh(meshFromPolygons(buildParts(tm, v, { tol: 0.2, fase: true }, { rx: 0, ry: 0 }).parts[0].polys));
  const n = want(v);
  const ok = st.shells === n && st.openEdges === 0;
  if (!ok) fails++;
  console.log(`${ok ? '✓' : '✗'} ${id}: ${st.shells} getrennte Teile (erwartet ${n}), offen ${st.openEdges}`);
}
// Bewegliche Halter: 8 getrennte Teile (Fuß, Schale, 2 Gewindestifte, 4 Muttern), passt aufs 256er-Bett
for (const id of ['handyhalter', 'tablethalter']) {
  checks++;
  const tm = TEMPLATES.find((t) => t.id === id)!.model;
  const m = meshFromPolygons(buildParts(tm, defaultValues(tm), { tol: 0.2, fase: true }, { rx: 0, ry: 0 }).parts[0].polys);
  const st = analyzeMesh(m, 45, 0);
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < m.pos.length; i++) {
    lo[i % 3] = Math.min(lo[i % 3], m.pos[i]);
    hi[i % 3] = Math.max(hi[i % 3], m.pos[i]);
  }
  const size = hi.map((h, i) => h - lo[i]);
  const ok = st.shells === 8 && st.openEdges === 0 && size[0] <= 256 && size[1] <= 256 && lo[2] > -0.01;
  if (!ok) fails++;
  console.log(`${ok ? '✓' : '✗'} ${id}: ${st.shells} Teile (erwartet 8), offen ${st.openEdges}, Größe ${size.map((v) => v.toFixed(1)).join(' × ')} mm, z ${lo[2].toFixed(2)}…${hi[2].toFixed(2)}, Überhang ${(st.overhangArea / 100).toFixed(2)} cm²`);
}
// Halter: Zeit je Bauteil und Varianten
{
  const sm = TEMPLATES.find((t) => t.id === 'schraube')!.model;
  for (const M of [6, 8, 12, 20])
    for (const fase of [true, false])
      for (const [lab, root] of [['schraube', [sm.root[0]]], ['mutter', [sm.root[1]]]] as const) {
        const st = analyzeMesh(meshFromPolygons(buildParts({ ...sm, root: root as any }, { ...defaultValues(sm), M, nut: true }, { tol: 0.2, fase }, { rx: 0, ry: 0 }).parts[0].polys));
        console.log(`   DIAG M${M} ${lab} fase ${fase}: offen ${st.openEdges}, Teile ${st.shells}, nm ${st.nonManifoldEdges}`);
      }
}
// Schraube + Mutter: alle Größen × Toleranzen × Längen müssen wasserdicht sein
{
  const sm = TEMPLATES.find((t) => t.id === 'schraube')!.model;
  for (const M of [6, 8, 10, 12, 16, 20])
    for (const tol of [0, 0.1, 0.2, 0.3, 0.4, 0.6, 1])
      for (const L of [8, 30, 150]) {
        checks++;
        const t0 = Date.now();
        const st = analyzeMesh(meshFromPolygons(buildParts(sm, { ...defaultValues(sm), M, L }, { tol, fase: true }, { rx: 0, ry: 0 }).parts[0].polys));
        const ok = st.manifold && st.openEdges === 0 && st.shells === 2;
        if (!ok) fails++;
        if (!ok || (tol === 0.2 && L === 30)) console.log(`${ok ? '✓' : '✗'} schraube M${M} L${L} tol ${tol}: offen ${st.openEdges}, Teile ${st.shells}, ${Date.now() - t0} ms`);
      }
}
for (const id of ['handyhalter', 'tablethalter']) {
  const tm = TEMPLATES.find((t) => t.id === id)!.model;
  const v0 = defaultValues(tm);
  tm.root.forEach((n, i) => {
    const t0 = Date.now();
    try {
      const out = buildParts({ ...tm, root: [n] }, v0, { tol: 0.2, fase: true }, { rx: 0, ry: 0 });
      const st = analyzeMesh(meshFromPolygons(out.parts[0].polys));
      const st4 = analyzeMesh(meshFromPolygons(buildParts({ ...tm, root: [n] }, v0, { tol: 0.4, fase: true }, { rx: 0, ry: 0 }).parts[0].polys));
      console.log(`   ⏱ ${id} Teil ${i}: ${Date.now() - t0} ms, ${st.triangles} Dreiecke, tol0.4: offen ${st4.openEdges} Teile ${st4.shells}`);
    } catch (e) {
      console.log(`   ⏱ ${id} Teil ${i}: FEHLER ${(e as Error).message}`);
    }
  });
  const P = Object.fromEntries(tm.params.map((p) => [p.key, p]));
  const variants: Record<string, Value>[] = [
    { W: P.W.min!, dev: P.dev.min!, bh: P.bh.min!, lip: P.lip.min!, ph: P.ph.min!, fd: P.fd.min! },
    { W: P.W.max!, dev: P.dev.max!, bh: P.bh.max!, lip: P.lip.max!, ph: P.ph.max!, fd: P.fd.max! },
    { kabel: false },
    { W: 100, dev: 14 },
    { dev: 7.5, lip: 10, ph: 80 },
    { schrauben: false },
  ];
  for (const vv of variants) {
    for (const [tol, fase] of [[0.2, true], [0.1, false], [0.15, true], [0.25, true], [0.3, true], [0.4, true], [0.5, false], [0, true], [0.7, true], [1, true]] as const) {
      checks++;
      const t0 = Date.now();
      try {
        const out = buildParts(tm, { ...v0, ...vv }, { tol, fase }, { rx: 0, ry: 0 });
        const m = meshFromPolygons(out.parts[0].polys);
        const st = analyzeMesh(m);
        const ok = st.manifold && st.shells === (vv.schrauben === false ? 2 : 8) && st.openEdges === 0;
        if (!ok) fails++;
        console.log(`${ok ? '✓' : '✗'} ${id} ${JSON.stringify(vv)} tol ${tol} fase ${fase}: ${st.shells} Teile, offen ${st.openEdges}, ${Date.now() - t0} ms`);
      } catch (e) {
        fails++;
        console.log(`✗ ${id} ${JSON.stringify(vv)} tol ${tol}: FEHLER ${(e as Error).message}`);
      }
    }
  }
}
const box = TEMPLATES.find((t) => t.id === 'box')!.model;
check('box Farbzonen', box, defaultValues(box), undefined, [{ z: 0, slot: 1 }, { z: 15, slot: 2 }]);
for (const joint of ['steck', 'duebel', 'kleben'] as JointType[]) {
  const org = TEMPLATES.find((t) => t.id === 'organizer')!.model;
  check(`organizer 240×160 geteilt (${joint})`, org, { ...defaultValues(org), L: 240, B: 160, H: 40, wall: 2.4, floor: 2 }, undefined, null, {
    opts: { ...DEFAULT_SPLIT, enabled: true, joint, pinD: 5, depth: 6 },
    bed: { size: 180, height: 180 },
  });
}
const plate = TEMPLATES.find((t) => t.id === 'plate')!.model;
check('lochplatte 240×120×10 geteilt (steck)', plate, { ...defaultValues(plate), L: 240, B: 120, T: 10 }, undefined, null, {
  opts: { ...DEFAULT_SPLIT, enabled: true, joint: 'steck', pinD: 5, depth: 6 },
  bed: { size: 180, height: 180 },
});
// Hohlraum automatisch
for (const id of ['box', 'wallholder', 'angle']) {
  const tm = TEMPLATES.find((t) => t.id === id)!.model;
  const big = id === 'box' ? { ...defaultValues(tm), L: 80, B: 60, H: 40, wall: 12, floor: 12 } : defaultValues(tm);
  check(`${id} mit Hohlraum`, tm, big, undefined, null, undefined, true, { enabled: true, wall: 2.4, roof: true });
}
{
  const { freeToModel, newPart, PRESETS } = await import('../src/cad/free');
  const block = newPart(PRESETS.find((p) => p.label === 'Quader')!, 1);
  block.size = [60, 40, 30];
  for (const dach of ['giebel', 'rund', 'flach']) {
    const cav = newPart(PRESETS.find((p) => p.label === 'Hohlraum')!, 2);
    cav.e.dach = dach;
    const fm = freeToModel([block, cav])!;
    check(`frei: Quader mit Hohlraum (${dach})`, fm, {});
  }
}
// Fächer: Setzkasten aus Quader + gleich großen negativen Teilen
{
  const { freeToModel, newPart, PRESETS, rasterHoles } = await import('../src/cad/free');
  const body = newPart(PRESETS.find((p) => p.label === 'Quader')!, 1);
  body.size = [200, 150, 60];
  body.pos = [0, 0, 30];
  for (const [nx, ny, nz, open] of [[4, 3, 1, true], [3, 2, 2, false]] as [number, number, number, boolean][]) {
    const r = rasterHoles(body, { nx, ny, nz, wall: 1.6, floor: 1.2, open, r: 1 });
    if ('error' in r) throw new Error(r.error);
    const holes = r.holes.map((h, i) => ({ ...h, id: 10 + i }));
    check(`frei: Setzkasten ${nx}×${ny}×${nz} ${open ? 'offen' : 'geschlossen'} (Fach ${r.cell.join('×')})`, freeToModel([body, ...holes])!, {});
  }
  // zu großer Setzkasten (wie beim Nutzer: 325 × 251 × 150) → automatisch geteilt mit Zapfen
  {
    const big = { ...body, size: [325, 251, 150] as [number, number, number], pos: [0, 0, 75] as [number, number, number] };
    const r = rasterHoles(big, { nx: 5, ny: 4, nz: 1, wall: 2, floor: 2, open: true, r: 1 });
    if ('error' in r) throw new Error(r.error);
    check('frei: großer Setzkasten 325×251×150 automatisch geteilt (steck)', freeToModel([big, ...r.holes.map((h, i) => ({ ...h, id: 100 + i }))])!, {}, undefined, null, {
      opts: { ...DEFAULT_SPLIT, enabled: true, joint: 'steck' },
      bed: { size: 256, height: 256 },
    });
  }
  // negatives Teil in 3 Stücke teilen
  const hole = newPart(PRESETS.find((p) => p.label === 'Hohlraum')!, 2);
  hole.kind = 'quader';
  hole.e = { r: 0 };
  hole.size = [90, 20, 10];
  hole.pos = [0, 0, 30];
  const r2 = rasterHoles(hole, { nx: 3, ny: 1, nz: 1, wall: 2, floor: 0, open: false, r: 0 });
  if ('error' in r2) throw new Error(r2.error);
  check('frei: negatives Teil in 3 Stücke geteilt', freeToModel([body, ...r2.holes.map((h, i) => ({ ...h, id: 50 + i }))])!, {});
}
const pm = photoModel(
  [[-20, -10], [20, -10], [25, 0], [20, 10], [-20, 10], [-25, 0]],
  [[[-5, -3], [5, -3], [5, 3], [-5, 3]]],
  50,
  20,
);
check('foto teil', pm, { ...defaultValues(pm), mode: 0 });
check('foto negativform', pm, { ...defaultValues(pm), mode: 1 });

// Frei bauen: jede Form einzeln, dazu Kombinationen mit Löchern, Text, Gelenken und zwei Farben
{
  let id = 1;
  const mk = (label: string, patch: Partial<FreePart> = {}): FreePart => ({ ...newPart(PRESETS.find((p) => p.label === label)!, id++), ...patch });
  for (const pr of PRESETS) {
    const p = mk(pr.label, { hole: false });
    check(`frei ${pr.label}`, freeToModel([p])!, {});
  }
  const platte = mk('Quader', { size: [70, 40, 4], pos: [0, 0, 2], e: { r: 4 } });
  check('frei Platte + Einstrich-Text + Gravur + Löcher (1 Farbe)', freeToModel([
    platte,
    mk('Text', { pos: [0, 6, 4.7], e: { text: 'Formwerk', font: 'einstrich', hoehe: 8, dicke: 1.6, strich: 0 } }),
    mk('Text', { hole: true, pos: [0, -10, 3.6], e: { text: 'Robert', font: 'einstrich', hoehe: 6, dicke: 1, strich: 0 } }),
    mk('Schraubloch', { pos: [-30, 0, 2], e: { d: 4, k: 8, L: 4 } }),
    mk('Magnetloch', { pos: [30, 0, 1.6] }),
  ])!, {});
  check('frei Platte + Text eingeschmolzen (1 Farbe)', freeToModel([
    mk('Quader', { size: [70, 40, 4], pos: [0, 0, 2], e: { r: 4 } }),
    mk('Text', { pos: [0, 6, 4.6], e: { text: 'Formwerk', hoehe: 8, dicke: 1.6, strich: 0 } }),
  ])!, {});
  {
    // Umriss-Schrift (wie im Browser erzeugt): Ring mit Loch, zweifarbig neben Löchern
    const ring = (r: number, n = 24): [number, number][] => Array.from({ length: n }, (_, i) => [r * Math.cos((2 * Math.PI * i) / n), r * Math.sin((2 * Math.PI * i) / n)] as [number, number]);
    const outline = { key: 'test', width: 1, shapes: [{ outer: ring(0.5), holes: [ring(0.3).reverse()] }] };
    check('frei Umriss-Text zweifarbig + Löcher', freeToModel([
      mk('Quader', { size: [70, 40, 4], pos: [0, 0, 2], e: { r: 4 } }),
      mk('Text', { pos: [0, 6, 4.8], slot: 2, outline, e: { text: 'O', font: 'sans', fett: true, hoehe: 12, dicke: 1.6, strich: 0 } }),
      mk('Text', { hole: true, pos: [0, -10, 3.6], outline, e: { text: 'O', font: 'sans', fett: true, hoehe: 8, dicke: 1, strich: 0 } }),
      mk('Schraubloch', { pos: [-30, 0, 2], e: { d: 4, k: 8, L: 4 } }),
      mk('Magnetloch', { pos: [30, 0, 1.6] }),
    ])!, {});
  }
  check('frei Scharnier an zwei Platten', freeToModel([
    mk('Scharnier', { pos: [0, 0, 4] }),
    mk('Quader', { size: [40, 20, 2.4], pos: [0, -(4 + 0.4 + 15) - 9, 1.2] }),
  ])!, {});
  check('frei gedrehter Keil + Sechskant-Loch + Kugelgelenk', freeToModel([
    mk('Keil', { rot: [0, 0, 45], pos: [0, 0, 5] }),
    mk('Sechskant', { hole: true, pos: [0, 0, 5] }),
    mk('Kugelgelenk', { pos: [40, 0, 15] }),
  ])!, {});
}

// ---------------------------------------------------------------- Baugruppe
for (const type of ['duebel', 'steck'] as const) {
  const cube = (x: number, y: number, z: number): ModelDef => ({ name: `Quader ${x}×${y}×${z}`, params: [], root: [{ type: 'cube', size: [x, y, z] }], source: 'custom' });
  const polys = (m: ModelDef) => buildParts(m, {}, { tol: 0.2, fase: true }, { rx: 0, ry: 0 }).parts.flatMap((p) => p.polys);
  const box = (ps: number[][][]) => {
    const mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
    for (const q of ps) for (const v of q) for (let k = 0; k < 3; k++) { mn[k] = Math.min(mn[k], v[k]); mx[k] = Math.max(mx[k], v[k]); }
    return { mn, mx };
  };
  const A = cube(80, 50, 12), B = cube(80, 50, 12), C = cube(80, 50, 10), D = cube(50, 12, 40);
  const ba = box(polys(A)), bd = box(polys(D));
  const W = ba.mx[0] - ba.mn[0];
  const items: AsmItem[] = [
    { id: 1, name: 'A', model: A, values: {}, pos: [0, 0, 0], rot: [0, 0, 0] },
    { id: 2, name: 'B', model: B, values: {}, pos: [W, 0, 0], rot: [0, 0, 0] },
    { id: 3, name: 'C (oben)', model: C, values: {}, pos: [0, 0, 12], rot: [0, 0, 0] },
    // stehende Wand hinten an B, um Z gedreht
    { id: 4, name: 'D (Wand, gedreht)', model: D, values: {}, pos: [W + (ba.mn[0] + ba.mx[0]) / 2 - (bd.mn[1] + bd.mx[1]) / 2, 0, 12], rot: [0, 0, 90] },
  ];
  const geo = items.map((it) => ({ id: it.id, polys: polys(it.model) }));
  const res = planJoints(items, geo, { ...DEFAULT_ASM_JOINTS, type }, 0.2);
  checks++;
  const total = res.contacts.reduce((a, c) => a + c.joints, 0);
  const ok = res.contacts.length >= 2 && total >= 3;
  if (!ok) fails++;
  console.log(`${ok ? '✓' : '✗'} Baugruppe (${type}): ${res.contacts.length} Berührungen, ${total} Verbinder, ${res.pins} Dübel ${res.warnings.join(' | ')}`);
  for (const c of res.contacts) console.log(`   ${items.find((i) => i.id === c.a)!.name} ↔ ${items.find((i) => i.id === c.b)!.name}: Achse ${'XYZ'[c.axis]}, ${c.joints}`);
  for (const it of items) {
    const mods = res.mods.get(it.id)!;
    check(`Baugruppe ${type}: ${it.name} mit ${mods.sub.length} Löchern, ${mods.add.length} Zapfen`, { ...it.model, mods }, {});
    // Volumen muss sich durch Löcher verringern
  }
  if (res.pins) check(`Baugruppe ${type}: Dübelplatte`, pinsModel(res.pins, 6, 8), {});
}

// ---------------------------------------------------------------- Import (STL)
await (async () => {
  // „Fremde“ Datei: Stern aus der CAD-Engine als STL exportieren und wieder einlesen
  const star: ModelDef = { name: 'Stern', params: [], source: 'custom', root: [{ type: 'extrude', h: 3, shape: { type: 'polygon', points: Array.from({ length: 10 }, (_, i) => [Math.round((i % 2 ? 6 : 15) * Math.cos((i * Math.PI) / 5) * 100) / 100, Math.round((i % 2 ? 6 : 15) * Math.sin((i * Math.PI) / 5) * 100) / 100] as [number, number]) } }] };
  const sp = buildParts(star, {}, { tol: 0.2, fase: true }, { rx: 0, ry: 0 }).parts[0].polys;
  const bin = stlBinary([meshFromPolygons(sp)]);
  const ascii = 'solid x\n' + sp.flatMap((pl) => Array.from({ length: pl.length - 2 }, (_, k) => `facet normal 0 0 0\nouter loop\n${[pl[0], pl[k + 1], pl[k + 2]].map((v) => `vertex ${v.join(' ')}`).join('\n')}\nendloop\nendfacet`)).join('\n') + '\nendsolid x\n';
  for (const [label, buf] of [['binär', bin.buffer.slice(bin.byteOffset, bin.byteOffset + bin.byteLength)], ['ASCII', new TextEncoder().encode(ascii).buffer]] as const) {
    checks++;
    try {
      const im = await parseMeshBuffer('stern', 'stl', buf as ArrayBuffer);
      const st = analyzeMesh(im.mesh);
      const ok = st.manifold && Math.abs(im.size[0] - 28.53) < 1.5 && Math.abs(im.size[2] - 3) < 0.01;
      if (!ok) fails++;
      console.log(`${ok ? '✓' : '✗'} STL-Import ${label}: ${st.triangles} Dreiecke, Größe ${im.size.join('×')}, wasserdicht ${st.manifold}`);
      await registerImported(meshFromJson(meshToJson(im)), false);
      const mk = (o: Partial<FreePart>): FreePart => ({ id: 1, kind: 'quader', name: 'x', hole: false, slot: 1, pos: [0, 0, 0], rot: [0, 0, 0], size: [10, 10, 10], e: {}, ...o });
      const fm = freeToModel([
        mk({ id: 1, size: [80, 40, 4], pos: [0, 0, 2] }),
        mk({ id: 2, kind: 'import', name: 'Logo', size: [im.size[0] * 1.5, im.size[1] * 1.5, 3], pos: [0, 0, 4 + 1.5 - 0.3], rot: [0, 0, 18], e: { ref: im.id }, slot: 2 }),
        mk({ id: 3, kind: 'import', name: 'Gravur', hole: true, size: [12, 12, 1.2], pos: [33, 0, 3.6], e: { ref: im.id } }),
      ])!;
      check(`Import ${label}: Platte mit eingraviertem Import`, fm, {});
      checks++;
      const r = runPipeline(fm, {}, { globals: { tol: 0.2, fase: true }, orientation: { rx: 0, ry: 0 }, zones: null, palette: [{ slot: 1, name: 'A', color: '#fff' }, { slot: 2, name: 'B', color: '#f00' }], material: 'pla', profile: PROFILES.standard, layer: 0.2, overhangDeg: 45, bedSize: 256, bedHeight: 256, split: { ...DEFAULT_SPLIT, enabled: false }, hollow: DEFAULT_HOLLOW });
      const imp = r.parts.find((p) => p.name === 'Import: Logo');
      const ok2 = !!imp && imp.stats.manifold && r.total.min[2] > -1e-6 && Math.abs(r.total.max[2] - 6.7) < 0.05 && r.parts.length === 2;
      if (!ok2) fails++;
      // Verschweißen: Platte + Logo als ein Körper (echte Vereinigung)
      const welded = freeToModel([
        mk({ id: 1, size: [80, 40, 4], pos: [0, 0, 2] }),
        mk({ id: 2, kind: 'import', name: 'Logo', size: [im.size[0] * 1.5, im.size[1] * 1.5, 3], pos: [0, 0, 4 + 1.5 - 0.3], rot: [0, 0, 18], e: { ref: im.id } }),
      ], { weldAll: true })!;
      checks++;
      if (welded.imports?.length) { fails++; console.log('✗ verschweißt: Import nicht in CSG'); }
      check(`Import ${label}: verschweißt zu einem Teil`, welded, {});
      console.log(`${ok2 ? '✓' : '✗'} Import ${label}: Logo als eigener Körper (Slot ${imp?.slot}), Höhe ${(r.total.max[2] - r.total.min[2]).toFixed(2)} mm, ${r.parts.length} Teile`);
    } catch (e) {
      fails++;
      console.log(`✗ STL-Import ${label}: FEHLER ${(e as Error).message}`);
    }
  }
})();

// ---------------------------------------------------------------- Schnell & sparsam
for (const id of ['hook', 'box', 'angle']) {
  const t = TEMPLATES.find((x) => x.id === id);
  if (!t) continue;
  checks++;
  const polys = buildParts(t.model, defaultValues(t.model), { tol: 0.2, fase: true }, { rx: 0, ry: 0 }).parts.flatMap((p) => p.polys);
  const plan = optimizePrint(meshFromPolygons(polys), { profile: PROFILES.standard, layer: 0.2, orientation: { rx: 0, ry: 0 } }, { load: false, fine: false, orient: true }, { overhangDeg: 45, density: 1.24, bedSize: 256, bedHeight: 256 });
  const ok = plan.after.grams < plan.before.grams && plan.after.minutes < plan.before.minutes;
  if (!ok) fails++;
  console.log(`${ok ? '✓' : '✗'} Optimieren ${id}: ${plan.before.grams.toFixed(1)} g / ${plan.before.minutes.toFixed(0)} min → ${plan.after.grams.toFixed(1)} g / ${plan.after.minutes.toFixed(0)} min (X ${plan.orientation.rx}°, Y ${plan.orientation.ry}°) – ${plan.notes.join(' | ')}`);
}

// ---------------------------------------------------------------- Texterkennung
{
  const cases: [string, Record<string, number>][] = [
    ['Box mit Deckel 120 x 80 x 50 mm, Wandstärke 2', { length: 120, width: 80, height: 50, wall: 2 }],
    ['Setzkasten für 12 Figuren, 3 × 4 Fächer, Fach 60 × 60 × 120 mm', { cols: 3, rows: 4, count: 12, cellL: 60, cellW: 60, cellH: 120 }],
    ['Kabelkanal 25 cm lang, 3 cm breit und 2 cm hoch', { length: 250, width: 30, height: 20 }],
    ['Platte Länge: 15,5 cm, Breite 8 cm, Dicke 4 mm mit vier Löchern M4', { length: 155, width: 80, height: 4, count: 4, hole: 4 }],
    ['Distanzhülse Außen 16, Innen M5, Höhe 12', { hole: 5, height: 12 }],
    ['Wandhalterung für eine Bohrmaschine, Halsdurchmesser 43 mm', { hole: 43 }],
    ['Halter um 5 mm versetzt, 60x40', { length: 60, width: 40 }],
    ['Organizer mit 6 Fächern 200 x 150 x 40', { count: 6, length: 200, width: 150, height: 40 }],
  ];
  for (const [txt, want] of cases) {
    checks++;
    const got = parseMeasuresFromText(txt) as Record<string, number>;
    const bad = Object.entries(want).filter(([k, v]) => got[k] !== v);
    const extra = Object.keys(got).filter((k) => !(k in want));
    const ok = !bad.length && !extra.length;
    if (!ok) fails++;
    console.log(`${ok ? '✓' : '✗'} Text „${txt}“ → ${JSON.stringify(got)}${bad.length ? ` FALSCH: ${bad.map(([k]) => k).join(',')}` : ''}${extra.length ? ` ZUVIEL: ${extra.join(',')}` : ''}`);
  }
  // Offline: Setzkasten aus Fachmaßen → Außenmaß
  checks++;
  const txt = 'Setzkasten 3 × 4 Fächer, Fach 60 × 60 × 120 mm, Wandstärke 2';
  const tpl = matchTemplate(txt);
  const vals = applyMeasures(structuredClone(tpl.model), defaultValues(tpl.model), parseMeasuresFromText(txt)) as Record<string, number>;
  const ok = tpl.id === 'organizer' && vals.nx === 3 && vals.ny === 4 && vals.L === 188 && vals.B === 250 && vals.wall === 2;
  if (!ok) fails++;
  console.log(`${ok ? '✓' : '✗'} Offline Setzkasten: ${tpl.id} L ${vals.L} B ${vals.B} H ${vals.H} nx ${vals.nx} ny ${vals.ny} wall ${vals.wall}`);
}

// ---------------------------------------------------------------- Lithophanie
for (const arc of [0, 180]) {
  checks++;
  const w = 60, h = 40;
  const lum = new Float32Array(w * h).map((_, i) => 0.5 + 0.5 * Math.sin(i * 0.37) * Math.cos(i * 0.011));
  const soup = lithoSoup({ w, h, lum }, { ...DEFAULT_LITHO, width: 70, arc });
  const m = weldTriangles(soup);
  const st = analyzeMesh(m.mesh);
  const ok = st.manifold && st.volume > 0;
  if (!ok) fails++;
  console.log(`${ok ? '✓' : '✗'} Lithophanie ${arc ? `gebogen ${arc}°` : 'flach'}: ${st.triangles} Dreiecke, ${m.size.map((v) => v.toFixed(1)).join(' × ')} mm, Volumen ${st.volume.toFixed(0)} mm³, offen ${st.openEdges}, nicht-manifold ${st.nonManifoldEdges}`);
}

// ---------------------------------------------------------------- Sammelplatte
{
  checks++;
  const tp = (id: string) => TEMPLATES.find((x) => x.id === id)!.model;
  const S = { globals: { tol: 0.2, fase: true }, orientation: { rx: 0, ry: 0 }, zones: null, palette: [{ slot: 1, name: 'A', color: '#fff' }], material: 'pla', profile: PROFILES.standard, layer: 0.2, overhangDeg: 45, bedSize: 256, bedHeight: 256, split: { ...DEFAULT_SPLIT, enabled: false } };
  const res = packPlates([
    { id: 1, name: 'Haken', model: tp('hook'), values: defaultValues(tp('hook')), copies: 6 },
    { id: 2, name: 'Box', model: tp('box'), values: defaultValues(tp('box')), copies: 3 },
    { id: 3, name: 'Hülse', model: tp('spacer'), values: defaultValues(tp('spacer')), copies: 10 },
  ], S);
  let overlap = 0, outside = 0, n = 0;
  for (const pl of res.plates) {
    const boxes = pl.objects.map((o) => {
      const mn = [Infinity, Infinity], mx = [-Infinity, -Infinity];
      for (const p of o.parts) for (let i = 0; i < p.mesh.pos.length; i += 3) for (let k = 0; k < 2; k++) { mn[k] = Math.min(mn[k], p.mesh.pos[i + k]); mx[k] = Math.max(mx[k], p.mesh.pos[i + k]); }
      return { mn, mx };
    });
    n += boxes.length;
    for (const b of boxes) if (b.mn[0] < -128 || b.mn[1] < -128 || b.mx[0] > 128 || b.mx[1] > 128) outside++;
    for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) if ([0, 1].every((k) => boxes[i].mn[k] < boxes[j].mx[k] - 0.01 && boxes[j].mn[k] < boxes[i].mx[k] - 0.01)) overlap++;
  }
  const ok = n === 19 && !overlap && !outside;
  if (!ok) fails++;
  console.log(`${ok ? '✓' : '✗'} Sammelplatte: ${n} Objekte auf ${res.plates.length} Platte(n), Überlappungen ${overlap}, außerhalb ${outside}`);
}

// ---------------------------------------------------------------- Stützen-Vorschau
{
  checks++;
  // Tisch: Säule 10×10×30, darauf Platte 60×60×4 → Überhang rundum, Stützen bis zum Bett
  const tisch: ModelDef = { name: 'Tisch', params: [], source: 'custom', root: [{ type: 'translate', v: [-5, -5, 0], children: [{ type: 'cube', size: [10, 10, 30.01] }] }, { type: 'translate', v: [-30, -30, 30], children: [{ type: 'cube', size: [60, 60, 4] }] }] };
  const polys = buildParts(tisch, {}, { tol: 0.2, fase: true }, { rx: 0, ry: 0 }).parts.flatMap((p) => p.polys);
  const m = meshFromPolygons(polys);
  const st = analyzeMesh(m, 45, 0);
  const cols = supportColumns([{ mesh: m, flags: st.overhangFlags }]);
  const allToBed = cols.every((c) => c.z0 < 0.01 && Math.abs(c.z1 - 29.8) < 0.05);
  const under = cols.filter((c) => Math.abs(c.x) < 5 && Math.abs(c.y) < 5).length;
  const ok = cols.length > 400 && allToBed && under === 0;
  if (!ok) fails++;
  console.log(`${ok ? '✓' : '✗'} Stützen-Vorschau Tisch: ${cols.length} Säulen, alle bis zum Bett ${allToBed}, unter der Säule ${under}`);
}

// ---------------------------------------------------------------- Slicer-Werkzeuge (Bambu/Orca)
await (async () => {
  // Fläche aufs Bett: nach dem Drehen muss die gewählte Normale nach unten zeigen
  checks++;
  let worst = 0;
  const rot = (v: number[], rx: number, ry: number) => {
    const m = rotateMesh({ pos: new Float64Array(v), tri: new Uint32Array([0, 0, 0]) }, rx, ry);
    return [m.pos[0], m.pos[1], m.pos[2]];
  };
  for (let i = 0; i < 50; i++) {
    const cur = { rx: (i * 37) % 360 - 180, ry: (i * 53) % 180 - 90 };
    const n0 = [Math.sin(i * 1.3), Math.cos(i * 0.7), Math.sin(i * 2.1) - 0.3];
    const l = Math.hypot(...n0);
    const base = n0.map((v) => v / l);
    const world = rot(base, cur.rx, cur.ry);
    const o = layOnFace(world as [number, number, number], cur);
    const after = rot(base, o.rx, o.ry);
    worst = Math.max(worst, Math.hypot(after[0], after[1], after[2] + 1));
  }
  const okF = worst < 1e-3;
  if (!okF) fails++;
  console.log(`${okF ? '✓' : '✗'} Fläche aufs Bett: größte Abweichung ${worst.toExponential(1)}`);

  // Skalieren + Spiegeln
  const box = TEMPLATES.find((x) => x.id === 'box')!.model;
  const S = { globals: { tol: 0.2, fase: true }, orientation: { rx: 0, ry: 0 }, zones: null, palette: [{ slot: 1, name: 'A', color: '#fff' }], material: 'pla', profile: PROFILES.standard, layer: 0.2, overhangDeg: 45, bedSize: 256, bedHeight: 256, split: { ...DEFAULT_SPLIT, enabled: false } };
  const r0 = runPipeline(box, defaultValues(box), S);
  const r1 = runPipeline({ ...box, xform: { scale: [-1.5, 1, 0.5] } }, defaultValues(box), S);
  const sz = (r: typeof r0) => [0, 1, 2].map((k) => r.total.max[k] - r.total.min[k]);
  checks++;
  const okS = r1.total.manifold && Math.abs(sz(r1)[0] - sz(r0)[0] * 1.5) < 0.05 && Math.abs(sz(r1)[2] - sz(r0)[2] * 0.5) < 0.05 && Math.abs(r1.total.volume - r0.total.volume * 0.75) / r0.total.volume < 0.01;
  if (!okS) fails++;
  console.log(`${okS ? '✓' : '✗'} Skalieren/Spiegeln: ${sz(r0).map((v) => v.toFixed(1)).join('×')} → ${sz(r1).map((v) => v.toFixed(1)).join('×')}, Volumen ×${(r1.total.volume / r0.total.volume).toFixed(3)}, wasserdicht ${r1.total.manifold}`);

  // Schneiden bei 30 % der Höhe mit Zapfen
  const r2 = runPipeline(box, defaultValues(box), { ...S, split: { ...DEFAULT_SPLIT, enabled: true, cutAt: { axis: 2, frac: 0.3 } } });
  checks++;
  const segs = r2.pieces?.filter((p) => p.kind === 'segment') ?? [];
  const okC = segs.length === 2 && segs.every((p) => p.manifold);
  if (!okC) fails++;
  console.log(`${okC ? '✓' : '✗'} Schneiden (Z 30 %): ${segs.length} Stücke, wasserdicht ${segs.every((p) => p.manifold)}, Verbinder ${r2.splitReport?.joints ?? '?'}`);

  // Modifier + Stütz-Blocker im 3MF
  const mk = (o: Partial<FreePart>): FreePart => ({ id: 1, kind: 'quader', name: 'x', hole: false, slot: 1, pos: [0, 0, 0], rot: [0, 0, 0], size: [10, 10, 10], e: {}, ...o });
  const fm = freeToModel([
    mk({ id: 1, name: 'Block', size: [60, 40, 20], pos: [0, 0, 10] }),
    mk({ id: 2, name: 'Verstärkung', role: 'modifier', size: [20, 40, 20], pos: [0, 0, 10], e: { mInfill: 80, mWalls: 5 } }),
    mk({ id: 3, name: 'Keine Stützen', role: 'blocker', size: [10, 10, 10], pos: [25, 0, 5] }),
  ])!;
  const r3 = runPipeline(fm, {}, S);
  const roles = r3.parts.filter((p) => p.role).map((p) => p.role);
  const blob = await threeMf([{ name: 'Test', parts: r3.parts.map((p) => ({ name: p.name, slot: p.slot, color: p.color, mesh: p.mesh, role: p.role, infill: p.infill, walls: p.walls })) }], { title: 'Test', bedSize: 256 });
  const zip = await JSZip.loadAsync(await blob.arrayBuffer());
  const cfg = await zip.file('Metadata/model_settings.config')!.async('string');
  checks++;
  const okM = roles.join(',') === 'modifier,blocker' && cfg.includes('subtype="modifier_part"') && cfg.includes('subtype="support_blocker"') && cfg.includes('sparse_infill_density" value="80%"') && Math.abs(r3.total.volume - 60 * 40 * 20) < 30;
  if (!okM) fails++;
  console.log(`${okM ? '✓' : '✗'} Modifier/Blocker: Rollen ${roles.join(',')}, 3MF-Untertypen ${okM ? 'ok' : 'fehlen'}, Druckvolumen ${r3.total.volume.toFixed(0)} mm³`);
})();

// ---------------------------------------------------------------- Einleger-Pause + Höhenbereiche
await (async () => {
  const mk = (o: Partial<FreePart>): FreePart => ({ id: 1, kind: 'quader', name: 'x', hole: false, slot: 1, pos: [0, 0, 0], rot: [0, 0, 0], size: [10, 10, 10], e: {}, ...o });
  const fm = freeToModel([
    mk({ id: 1, name: 'Block', size: [40, 40, 10], pos: [0, 0, 5] }),
    mk({ id: 2, kind: 'einleger', name: 'Magnet', hole: true, pos: [0, 0, 4], e: { typ: 'magnet', d: 8, h: 3 } }),
    mk({ id: 3, kind: 'einleger', name: 'Mutter', hole: true, pos: [12, 0, 3], e: { typ: 'm4' } }),
  ])!;
  const S = { globals: { tol: 0.2, fase: true }, orientation: { rx: 0, ry: 0 }, zones: null, palette: [{ slot: 1, name: 'A', color: '#fff' }], material: 'pla', profile: PROFILES.standard, layer: 0.2, overhangDeg: 45, bedSize: 256, bedHeight: 256, split: { ...DEFAULT_SPLIT, enabled: false } };
  const r = runPipeline(fm, {}, S);
  checks++;
  // Magnet: Tasche 3,2 hoch, Mitte 4 → Oberkante 5,6; Mutter M4: 3,4 hoch, Mitte 3 → 4,7
  const tops = (r.pauses ?? []).map((p) => p.top.toFixed(2)).join(',');
  const okP = r.total.manifold && tops === '4.70,5.60';
  if (!okP) fails++;
  const blob = await threeMf([{ name: 'T', parts: r.parts.map((p) => ({ name: p.name, slot: p.slot, color: p.color, mesh: p.mesh })) }], { title: 'T', bedSize: 256, layer: 0.2, pauses: r.pauses, ranges: [{ from: 0, to: 4, layer: 0.12 }, { from: 4, to: 10, infill: 0.5, walls: 4 }] });
  const zip = await JSZip.loadAsync(await blob.arrayBuffer());
  const g = await zip.file('Metadata/custom_gcode_per_layer.xml')?.async('string');
  const rg = await zip.file('Metadata/layer_config_ranges.xml')?.async('string');
  const ok3 = !!g && g.includes('top_z="4.8"') && g.includes('top_z="5.8"') && g.includes('M400 U1') && !!rg && rg.includes('<option opt_key="layer_height">0.12</option>') && rg.includes('50%');
  if (!ok3) fails++;
  console.log(`${okP && ok3 ? '✓' : '✗'} Einleger: Taschen-Oberkanten ${tops}, Pausen/Höhenbereiche im 3MF ${ok3}`);
  if (!okP) checks--; // zusammen gezählt

  // Variable Schichthöhe: Halbkugel → fein oben (flach), grob unten (steil)
  const dome: ModelDef = { name: 'Kuppel', params: [], source: 'custom', root: [{ type: 'sphere', r: 25 }] };
  const dm = meshFromPolygons(buildParts(dome, {}, { tol: 0.2, fase: true }, { rx: 0, ry: 0 }).parts.flatMap((p) => p.polys));
  const ar = adaptiveRanges(dm);
  const topL = ar[ar.length - 1]?.layer ?? 0, midL = ar.find((x) => x.from <= 25 && x.to >= 25)?.layer ?? 0;
  const n = layerCount(50, 0.2, ar);
  const merged = mergeRanges(ar, [{ from: 10, to: 20, infill: 0.6 }], 50);
  checks++;
  const okA = ar.length >= 3 && topL <= 0.12 && midL >= 0.24 && merged.some((m) => m.infill === 0.6) && n > 0;
  if (!okA) fails++;
  console.log(`${okA ? '✓' : '✗'} Variable Schichthöhe Kugel: ${ar.length} Bereiche, oben ${topL} mm, Mitte ${midL} mm, ${n} Schichten statt 250`);
})();

// ---------------------------------------------------------------- Etui aus Foto + Mausohren
{
  const outer = [[-30, -15], [30, -15], [35, 0], [30, 15], [-30, 15], [-35, 0]] as [number, number][];
  const pm = photoModel(outer, [], 70, 30, 'Etui-Test');
  check('Foto → Etui mit Deckel', pm, { ...defaultValues(pm), mode: 2, depth: 12 });
  const S = { globals: { tol: 0.2, fase: true }, orientation: { rx: 0, ry: 0 }, zones: null, palette: [{ slot: 1, name: 'A', color: '#fff' }], material: 'pla', profile: PROFILES.standard, layer: 0.2, overhangDeg: 45, bedSize: 256, bedHeight: 256, split: { ...DEFAULT_SPLIT, enabled: false } };
  const plate: ModelDef = { name: 'Platte', params: [], source: 'custom', root: [{ type: 'cube', size: [60, 40, 3] }] };
  const r = runPipeline(plate, {}, { ...S, ears: 12 });
  const ears = r.parts.find((p) => p.name.startsWith('Mausohren'));
  const n = earPoints(mergeMeshes(r.parts.filter((p) => !p.name.startsWith('Mausohren')).map((p) => p.mesh))).length;
  checks++;
  const ok = !!ears && ears.stats.manifold && n >= 4;
  if (!ok) fails++;
  console.log(`${ok ? '✓' : '✗'} Mausohren an Platte: ${n} Ecken, Teil ${ears?.name ?? 'fehlt'}, wasserdicht ${ears?.stats.manifold}`);
}

// ---------------------------------------------------------------- Malen → 3MF + hohle Vase
await (async () => {
  const cube: ModelDef = { name: 'Würfel', params: [], source: 'custom', root: [{ type: 'cube', size: [20, 20, 20] }] };
  const m = meshFromPolygons(buildParts(cube, {}, { tol: 0.2, fase: true }, { rx: 0, ry: 0 }).parts[0].polys);
  const n = m.tri.length / 3;
  const pc = new Uint8Array(n), ps = new Uint8Array(n);
  pc[0] = 2; pc[1] = 3; pc[2] = 4; ps[3] = 1; ps[4] = 2;
  const blob = await threeMf([{ name: 'W', parts: [{ name: 'W', slot: 1, color: '#fff', mesh: m, paintColor: pc, paintSupport: ps }] }], { title: 'W', bedSize: 256 });
  const zip = await JSZip.loadAsync(await blob.arrayBuffer());
  const xml = await zip.file('3D/3dmodel.model')!.async('string');
  checks++;
  const ok = xml.includes('paint_color="8"') && xml.includes('paint_color="0C"') && xml.includes('paint_color="1C"') && xml.includes('paint_supports="4"') && xml.includes('paint_supports="8"');
  if (!ok) fails++;
  console.log(`${ok ? '✓' : '✗'} Malen: Farb- und Stützen-Bemalung im 3MF (Bambu/Orca-Kodierung)`);
  const vase = TEMPLATES.find((x) => x.id === 'vase')!.model;
  check('Vase hohl (Wand 2 mm) mit Waben', vase, { ...defaultValues(vase), wall: 2, muster: 3, H: 80 });
})();

// ---------------------------------------------------------------- Teilen per Link
await (async () => {
  checks++;
  try {
    const t = TEMPLATES.find((x) => x.id === 'vase')!;
    const v = { ...defaultValues(t.model), H: 123 };
    const l1 = await makeShareLink(structuredClone(t.model), v);
    const r1 = await readShareHash(new URL(l1).hash);
    const fm = freeToModel([{ id: 1, kind: 'quader', name: 'Block', hole: false, slot: 1, pos: [0, 0, 5], rot: [0, 0, 0], size: [30, 20, 10], e: {} }])!;
    const l2 = await makeShareLink(fm, {});
    const r2 = await readShareHash(new URL(l2).hash);
    const ok = r1?.model.templateId === 'vase' && r1.values.H === 123 && l1.length < 400 && JSON.stringify(r2?.model.root) === JSON.stringify(fm.root);
    if (!ok) fails++;
    console.log(`${ok ? '✓' : '✗'} Teilen per Link: Vorlage ${l1.length} Zeichen, eigenes Modell ${l2.length} Zeichen, zurückgelesen ${ok}`);
  } catch (e) {
    fails++;
    console.log(`✗ Teilen per Link: ${(e as Error).message}`);
  }
})();

console.log(`\n${checks - fails} von ${checks} Prüfungen bestanden.`);
if (fails) process.exit(1);
