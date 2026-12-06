import { useState } from 'react';
import { readMeshFile, type ImportedMesh } from '../mesh/importMesh';
import { isNativeApp, nativeSave, openExternal } from '../platform/native';
import { useStore } from '../state/store';

/**
 * Echte 3D-Form aus einem Foto über MakerWorld „Image to 3D“ (extern, im Browser):
 * Foto speichern, dort umwandeln, fertige STL/3MF hier übernehmen und auf Höhe skalieren.
 */
const MAKERLAB = 'https://makerworld.com/makerlab/imageTo3d';
/** Android graut STL/3MF bei festem Dateityp aus → dort alle Dateien zulassen */
const ANDROID = typeof navigator !== 'undefined' && /Android/i.test(navigator.userAgent);

export function MeshyCard({ photo }: { photo: HTMLCanvasElement }) {
  const { dispatch } = useStore();
  const [height, setHeight] = useState(60);

  /** Fertiges Netz als Modell übernehmen, auf die gewünschte Höhe skaliert */
  const adopt = (im: ImportedMesh, how: string) => {
    const s = height > 0 && im.size[2] > 0 ? height / im.size[2] : 1;
    const size: [number, number, number] = [im.size[0] * s, im.size[1] * s, im.size[2] * s];
    dispatch({
      type: 'setModel',
      model: {
        name: 'Modell aus Foto',
        description: `${how}, ${size.map((v) => Math.round(v)).join(' × ')} mm. Größe über ⤢ Skalieren anpassen.`,
        params: [],
        root: [],
        source: 'photo',
        imports: [{ ref: im.id, name: 'Modell aus Foto', slot: 1, pos: [0, 0, 0], rot: [0, 0, 0], size }],
      },
      values: {},
    });
    dispatch({ type: 'toast', kind: 'ok', text: 'Echte 3D-Form übernommen – im Schritt „Drucken“ prüfen (Stützen meist nötig)' });
  };

  const savePhoto = async () => {
    const blob: Blob = await new Promise((res) => photo.toBlob((b) => res(b!), 'image/jpeg', 0.92));
    if (isNativeApp()) return nativeSave('foto-fuer-makerworld.jpg', blob);
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'foto-fuer-makerworld.jpg';
    a.click();
  };
  const importFile = async (f: File | undefined) => {
    if (!f) return;
    try {
      adopt(await readMeshFile(f), `Aus MakerWorld „Image to 3D“ übernommen (${f.name})`);
    } catch (e) {
      dispatch({ type: 'toast', kind: 'err', text: (e as Error).message });
    }
  };

  return (
    <div className="rounded-xl border border-[#00ae42]/60 bg-[#00ae42]/5 p-3 space-y-2.5">
      <div className="text-[13.5px] font-medium text-white">🪄 Echte 3D-Form aus dem Foto</div>
      <p className="text-[12px] text-slate-300 leading-snug">
        Für Figuren, Tiere, Deko und alles Organische: Das Foto wird auf MakerWorld (Bambu Lab) in ein 3D-Modell umgewandelt und hier übernommen.
      </p>
      <label className="flex items-center gap-2 text-[12.5px] text-slate-300">
        Höhe des Gegenstands
        <input
          inputMode="decimal"
          className="w-20 h-8 rounded-md bg-[#0d1117] border border-[#30363d] px-2 text-[13px] text-slate-100"
          value={height}
          onChange={(e) => setHeight(Math.max(5, Math.min(250, parseFloat(e.target.value.replace(',', '.')) || 0)))}
        />
        mm
      </label>
        <div className="space-y-2">
          <p className="text-[12px] text-slate-300 leading-snug">
            Bambu Labs MakerWorld wandelt das Foto um (Tripo, Hunyuan, Meshy u. a. zur Auswahl). Jedes Konto hat Gratis-Versuche, danach kostet es MakerLab-Credits.
          </p>
          <ol className="text-[12px] text-slate-300 space-y-1.5 list-decimal pl-4">
            <li>
              <button className="underline text-[#3ddc84]" onClick={savePhoto}>
                Foto speichern
              </button>{' '}
              (falls es nicht schon in der Galerie ist)
            </li>
            <li>
              <button className="underline text-[#3ddc84]" onClick={() => openExternal(MAKERLAB)}>
                MakerWorld „Image to 3D“ öffnen
              </button>
              , anmelden, Foto hochladen, Modell erzeugen und als STL oder 3MF herunterladen
            </li>
            <li>Zurück hierher und die Datei übernehmen:</li>
          </ol>
          <label className="h-10 rounded-lg bg-[#00ae42] text-white text-[13.5px] font-medium flex items-center justify-center gap-2 cursor-pointer">
            📥 Fertiges Modell übernehmen
            <input type="file" accept={ANDROID ? undefined : '.stl,.3mf,.obj'} className="hidden" onChange={(e) => (importFile(e.target.files?.[0]), (e.target.value = ''))} />
          </label>
        </div>
      <p className="text-[11px] text-slate-500 leading-snug">Tipp: Gegenstand vor ruhigem Hintergrund, gut ausgeleuchtet, ganz im Bild.</p>
    </div>
  );
}
