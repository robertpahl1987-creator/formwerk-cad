import { buildParts } from '../src/cad/build';
import { analyzeMesh, meshFromPolygons } from '../src/mesh/mesh';
import type { ModelDef } from '../src/cad/types';
const pitchOf: Record<number, number> = { 6: 1, 8: 1.25, 10: 1.5, 12: 1.75, 16: 2, 20: 2.5 };
const sOf: Record<number, number> = { 6: 10, 8: 13, 10: 16, 12: 18, 16: 24, 20: 30 };
for (const start of ['top-0.6', 'top-0.3', 'top-1', 'top-1.5', 'half', 'top-pitch']) {
  let bad = 0;
  const notes: string[] = [];
  for (const M of [6, 8, 10, 12, 16, 20])
    for (const tol of [0, 0.1, 0.2, 0.3, 0.4, 0.6]) {
      const top = M * 0.65;
      const z = start === 'top-0.6' ? top - 0.6 : start === 'top-0.3' ? top - 0.3 : start === 'top-1' ? top - 1 : start === 'top-1.5' ? top - 1.5 : start === 'half' ? top / 2 : top - pitchOf[M];
      const model: ModelDef = {
        name: 't', params: [], source: 'template',
        root: [
          { type: 'cylinder', d: sOf[M] * 1.1547, h: top, fn: 6 },
          { type: 'translate', v: [0, 0, z], children: [{ type: 'thread', d: M - 2 * tol, pitch: pitchOf[M], h: 30 + top - z, iso: true, chamfer: true }] },
        ],
      };
      try {
        const st = analyzeMesh(meshFromPolygons(buildParts(model, {}, { tol, fase: true }, { rx: 0, ry: 0 }).parts[0].polys));
        if (st.openEdges || st.shells !== 1) { bad++; notes.push(`M${M}/${tol}:${st.openEdges}`); }
      } catch (e) { bad++; notes.push(`M${M}/${tol}:ERR`); }
    }
  console.log(`EXP ${start}: ${bad} fehlerhaft ${notes.join(' ')}`);
}
