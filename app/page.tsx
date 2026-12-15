'use client';

import { useEffect, useMemo, useState } from 'react';
import { RefreshCw, Maximize2, X } from 'lucide-react';
import AnatomyScene from './scene';
import { edition, ORGAN_TINTS, type Atlas, type SceneState, type Sex, type SystemId } from './anatomy';
import { parseSurface, surfaceName } from './body-surface';
import TERMS_AR from './terms-ar.json';

// Male or female (owner request 2026-11-22). The female model is a different reference body (HuBMAP female v1.10): it
// has the skin, organs and female organs, its own spine, pelvis and knees, bones borrowed from the male model, and
// the leg muscles of a second woman; it has no muscles of the trunk or arms. A tap on its skin anywhere selects that
// area of the body.
// Changed 2026-11-22 (owner decision): the current female model is not good enough (no muscles of the trunk or arms),
// so the «ذكر / أنثى» choice is hidden and only the male model shows, until a complete female model is bought and
// added. Set this to true when it is in place; everything else for the female model stays ready.
const FEMALE_READY = false;
const SEX_KEY = 'human-atlas-sex';
const savedSex = (): Sex => {
  try {
    return FEMALE_READY && localStorage.getItem(SEX_KEY) === 'female' ? 'female' : 'male';
  } catch {
    return 'male';
  }
};

// Five simple views (owner request 2026-11-22; two until then): each button shows what its name says.
// «العضلات» opens first: the muscles over the skeleton, with tendons, eyes and ears. «العظام»: the skeleton with its
// cartilage and ligaments. «الأعضاء الداخلية»: heart, lungs (airways), stomach and gut, liver, kidneys and bladder,
// glands, spleen and brain. «الأوعية والأعصاب»: arteries, veins, the heart they leave from, and the nerves the
// source has (mainly the brain, the eyes and the face). «كل شي»: everything, the reproductive organs and skin too.
type Layer = 'muscles' | 'bones' | 'organs' | 'vessels' | 'all';
const LAYER_ORDER: Layer[] = ['muscles', 'bones', 'organs', 'vessels', 'all'];
// The app's language (owner request 2026-12-12): the names the patient sees follow the language chosen in the app (☰),
// sent by the page around the model in the link (?lang=ar or ?lang=en) and in { type: 'HUMAN_ATLAS_LANGUAGE', language }.
// The doctor always gets the English names (`name`), as before.
type Lang = 'ar' | 'en';
const langOf = (value: unknown): Lang | null => {
  const text = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return text.startsWith('ar') ? 'ar' : text.startsWith('en') ? 'en' : null;
};
const startLang = (): Lang => {
  try { return langOf(new URLSearchParams(location.search).get('lang')) ?? 'ar'; } catch { return 'ar'; }
};
const UI: Record<Lang, { layers: Record<Layer, string>; views: string; controls: string; flip: string; flipLabel: string; reset: string; resetLabel: string; clear: string; clearLabel: string; loading: string; male: string; female: string; sexLabel: string }> = {
  ar: {
    layers: { muscles: 'العضلات', bones: 'العظام', organs: 'الأعضاء الداخلية', vessels: 'الأوعية والأعصاب', all: 'كل شي' },
    views: 'العرض', controls: 'التحكم', flip: 'لف', flipLabel: 'لف الجسم أمام أو خلف', reset: 'رجوع', resetLabel: 'رجوع للجسم كامل',
    clear: 'إلغاء الكل', clearLabel: 'إلغاء كل الأجزاء المختارة', loading: 'جاري التحميل…', male: 'ذكر', female: 'أنثى', sexLabel: 'ذكر أو أنثى',
  },
  en: {
    layers: { muscles: 'Muscles', bones: 'Bones', organs: 'Organs', vessels: 'Vessels & nerves', all: 'Everything' },
    views: 'View', controls: 'Controls', flip: 'Turn', flipLabel: 'Turn the body front or back', reset: 'Reset', resetLabel: 'Back to the whole body',
    clear: 'Clear all', clearLabel: 'Clear all selected parts', loading: 'Loading…', male: 'Male', female: 'Female', sexLabel: 'Male or female',
  },
};
// The language message from the page around the model.
const languageMessageOf = (data: unknown): Lang | null => {
  if (!data || typeof data !== 'object') return null;
  const message = data as { type?: unknown; language?: unknown; lang?: unknown };
  return message.type === 'HUMAN_ATLAS_LANGUAGE' ? langOf(message.language ?? message.lang) : null;
};
const ALL_SYSTEMS: SystemId[] = ['muscular', 'skeletal', 'connective', 'sensory', 'cardiac', 'respiratory', 'digestive', 'urinary', 'endocrine', 'nervous', 'peripheral', 'brain', 'lymphatic', 'arterial', 'venous', 'reproductive', 'integumentary'];
const LAYERS: Record<Sex, Record<Layer, SystemId[]>> = {
  male: {
    muscles: ['muscular', 'skeletal', 'connective', 'sensory'],
    bones: ['skeletal', 'connective'],
    organs: ['cardiac', 'respiratory', 'digestive', 'urinary', 'endocrine', 'nervous', 'brain', 'lymphatic'],
    // The nerves of the arms, legs and trunk (Z-Anatomy, 2026-12-12) show with the vessels.
    vessels: ['arterial', 'venous', 'nervous', 'peripheral', 'cardiac'],
    all: ALL_SYSTEMS,
  },
  female: {
    muscles: ['muscular', 'donor-muscle', 'skeletal', 'borrowed', 'connective', 'sensory', 'integumentary'],
    bones: ['skeletal', 'borrowed', 'connective'],
    organs: ['cardiac', 'respiratory', 'digestive', 'urinary', 'endocrine', 'nervous', 'brain', 'lymphatic'],
    vessels: ['arterial', 'venous', 'nervous', 'cardiac'],
    all: [...ALL_SYSTEMS, 'donor-muscle', 'borrowed', 'pregnancy'],
  },
};
// The male source has no outer surface for the liver and lungs: they are its vessels, ducts and airways. Those vessels
// belong to the organs view too, so the liver and the lungs show there.
const ORGAN_CONCEPTS = new Set(['liver', 'left lung', 'right lung', 'heart', 'left kidney', 'right kidney', 'spleen', 'pancreas', 'stomach', 'gallbladder']);

const initial = (sex: Sex): SceneState => ({
  explode: 0,
  visible: LAYERS[sex].muscles,
  selected: [],
  highlighted: [],
  highlightedAreas: [],
  isolate: false,
  view: 'front',
  rotate: false,
  reset: 0,
});

// A message from the page around the model (Bubble) that clears the selection and the doctor's highlight, for example
// when the patient starts a new chat with «+». The main form is { type: 'HUMAN_ATLAS_CLEAR' }; simpler forms work too.
const isClearMessage = (data: unknown): boolean => {
  if (data === 'clear' || data === 'HUMAN_ATLAS_CLEAR') return true;
  if (!data || typeof data !== 'object') return false;
  const message = data as { type?: unknown; action?: unknown };
  return (
    message.type === 'HUMAN_ATLAS_CLEAR' ||
    message.type === 'CLEAR_SELECTION' ||
    message.action === 'clear'
  );
};

// The doctor's highlight (2026-11-20; areas added 2026-11-22): when the doctor asks the patient to press or check a
// place, the page around the model sends { type: 'HUMAN_ATLAS_HIGHLIGHT', parts: [...], regions: [{area, side}] }
// (bodyHighlight from the doctor's reply). The areas work on both models; the part names are the male model's.
// The place turns violet, a different colour from the patient's own selection. Empty lists remove it.
type Highlight = { parts: string[]; regions: { area: string; side: string }[] };
const highlightOf = (data: unknown): Highlight | null => {
  if (!data || typeof data !== 'object') return null;
  const message = data as { type?: unknown; parts?: unknown; regions?: unknown };
  if (message.type !== 'HUMAN_ATLAS_HIGHLIGHT') return null;
  const parts = Array.isArray(message.parts) ? message.parts.filter((part): part is string => typeof part === 'string') : [];
  const regions = Array.isArray(message.regions)
    ? message.regions.filter((r): r is { area: string; side: string } => !!r && typeof r === 'object' && typeof (r as { area?: unknown }).area === 'string')
      .map(r => ({ area: r.area, side: typeof r.side === 'string' ? r.side : 'both' }))
    : [];
  return { parts, regions };
};

// The doctor's areas that are areas of the skin (the rest are organs, or small places shown by their parts).
const SKIN_AREA: Record<string, string> = Object.fromEntries([
  ...['head', 'neck', 'shoulder', 'upper_arm', 'forearm', 'hand', 'fingers', 'chest', 'upper_back', 'abdomen', 'lower_back',
    'pelvis', 'hip', 'buttock', 'thigh', 'knee', 'knee_back', 'shin', 'calf', 'ankle', 'heel', 'foot_top'].map(area => [area, area]),
  ['thigh_front', 'thigh'], ['thigh_back', 'thigh'], ['thigh_inner', 'thigh'], ['thigh_outer', 'thigh'], ['lower_leg', 'shin'],
  ['groin', 'pelvis'], ['elbow', 'forearm'], ['wrist', 'hand'], ['thumb', 'hand'], ['face', 'head'], ['jaw', 'head'],
]);

// Blood vessels are left out of a highlight: the patient checks the muscle, bone or organ.
const VESSEL = /\b(?:artery|arteries|arterial|vein|veins|venous|aorta|vena|trunk|arch|plexus|sinus)\b/i;
const sideOfName = (name: string) => (/\bright\b/i.test(name) ? 'right' : /\bleft\b/i.test(name) ? 'left' : null);

// Several parts can be selected (2026-11-20): their names go to the chat together in `name`, joined with " | ", so
// Bubble keeps sending one text field; `names` and `ids` list them too.
const SEPARATOR = ' | ';

// The selected part's name in Arabic for the chip above the chat box (owner request 2026-11-25): a simple name a patient
// understands, «عضلة في الرقبة – الجهة اليمنى», not the Latin anatomy name. An organ, a bone or a part of the brain uses
// its Arabic anatomical name when the model's dictionary has one («الرئة اليمنى»، «عظم الفخذ الأيسر»).
const KIND_AR: Partial<Record<SystemId, string>> = {
  muscular: 'عضلة', 'donor-muscle': 'عضلة', skeletal: 'عظمة', borrowed: 'عظمة', connective: 'وتر أو رباط', arterial: 'شريان',
  venous: 'وريد', nervous: 'عصب', peripheral: 'عصب', sensory: 'جزء من', integumentary: 'الجلد',
};
const ORGAN_SYSTEMS = new Set<string>(['cardiac', 'respiratory', 'digestive', 'urinary', 'endocrine', 'lymphatic', 'brain', 'reproductive', 'pregnancy']);

export default function Home() {
  const [sex, setSex] = useState<Sex>('male');
  const [atlas, setAtlas] = useState<Atlas | null>(null);
  const [state, setState] = useState<SceneState>(() => initial('male'));
  const [layer, setLayer] = useState<Layer>('muscles');
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState('');
  const [regions, setRegions] = useState<Record<Sex, Record<string, string>> | null>(null);
  const [lang, setLang] = useState<Lang>(startLang);
  const ui = UI[lang];

  // The patient's last choice of model is remembered on this device.
  useEffect(() => {
    const remembered = savedSex();
    if (remembered !== 'male') {
      setSex(remembered);
      setState(initial(remembered));
    }
  }, []);

  useEffect(() => {
    const abort = new AbortController();
    setAtlas(null);
    setProgress(0);
    setError('');
    fetch(edition(sex).manifest, { signal: abort.signal })
      .then(response => {
        if (!response.ok) throw new Error('Unable to load anatomy');
        return response.json();
      })
      .then(data => setAtlas(data as Atlas))
      .catch(err => {
        if (err.name !== 'AbortError') setError(err.message);
      });
    return () => abort.abort();
  }, [sex]);

  // Each part's simple area (generated by the doctor's server project from the same rules), for the highlight by area.
  useEffect(() => {
    fetch('/models/regions.json')
      .then(response => (response.ok ? response.json() : null))
      .then(data => setRegions(data as Record<Sex, Record<string, string>> | null))
      .catch(() => setRegions(null));
  }, []);

  const parts = useMemo(
    () => new Map(atlas?.parts.map(p => [p.id, p])),
    [atlas]
  );
  // The vessels inside the organs that the source models only that way (the liver, the lungs): shown in the organs view.
  const organExtras = useMemo(() => {
    if (!atlas || sex !== 'male') return new Set<string>();
    return new Set(atlas.concepts.filter(c => ORGAN_CONCEPTS.has(c.name.toLowerCase())).flatMap(c => c.elements));
  }, [atlas, sex]);
  const extraFor = (view: Layer) => (view === 'organs' ? organExtras : new Set<string>());
  // Natural organ colours (2026-12-12) in the organs and «كل شي» views: every part of an organ takes the organ's colour
  // (the liver's veins and arteries become liver-coloured there). The heart keeps its coronary vessels red and blue.
  const organTints = useMemo(() => {
    const tints: Record<string, number> = {};
    if (!atlas || sex !== 'male') return tints;
    const systemOf = new Map(atlas.parts.map(p => [p.id, p.system]));
    for (const concept of atlas.concepts) {
      const name = concept.name.toLowerCase();
      const index = ORGAN_TINTS.findIndex(tint => tint.organ.test(name));
      if (index < 0) continue;
      for (const id of concept.elements) {
        if (name === 'heart' && !['cardiac', 'muscular'].includes(systemOf.get(id) ?? '')) continue;
        tints[id] = index + 1;
      }
    }
    return tints;
  }, [atlas, sex]);
  const noTints = useMemo(() => ({}) as Record<string, number>, []);
  const tintsFor = (view: Layer) => (view === 'organs' || view === 'all' ? withBrain : noTints);
  // Owner's test 2026-12-15, the organs view:
  // - the urethra hung alone below the bladder (in a man it runs through the penis, which shows only in «كل شي»);
  // - the eye nerves and the deep parts of the brain (corpus callosum, putamen…) showed yellow, the nerves' colour.
  // So in the organs view the urethra and the nerves are hidden (they show with the vessels and nerves, and in
  // «كل شي»), and every other part of the nervous system takes the brain's colour.
  const NERVE = /\b(?:nerve|nerves|ganglion|ganglia)\b/i;
  const { hiddenInOrgans, withBrain } = useMemo(() => {
    const hidden: string[] = [];
    const tints = { ...organTints };
    if (!atlas || sex !== 'male') return { hiddenInOrgans: hidden, withBrain: tints };
    const brainTint = ORGAN_TINTS.findIndex(tint => tint.organ.test('brain')) + 1;
    for (const part of atlas.parts) {
      if (part.name === 'Urethra') hidden.push(part.id);
      else if (part.system === 'nervous' && NERVE.test(part.name)) hidden.push(part.id);
      else if (part.system === 'nervous' && !tints[part.id]) tints[part.id] = brainTint;
    }
    return { hiddenInOrgans: hidden, withBrain: tints };
  }, [atlas, sex, organTints]);
  const noHidden = useMemo(() => [] as string[], []);
  // The liver's surface in this source is its eight «hepatovenous segments», filed as veins: in the vessels view they
  // drew a big blue liver over the vessels, so there they are hidden; the liver's own veins and arteries stay.
  const hiddenInVessels = useMemo(() => atlas && sex === 'male'
    ? atlas.parts.filter(p => /^hepatovenous segment\b/i.test(p.name)).map(p => p.id) : [], [atlas, sex]);
  const hiddenFor = (view: Layer) => (view === 'organs' ? hiddenInOrgans : view === 'vessels' ? hiddenInVessels : noHidden);
  const idsByName = useMemo(
    () => new Map(atlas?.parts.map(p => [p.name.toLowerCase(), p.id])),
    [atlas]
  );

  // The selected parts go to the page around the model (Bubble) after every change: the last tapped part in id, and
  // all of them in name (joined), names and ids. After «إلغاء الكل» the name is empty. A tap on the female model's
  // skin is sent as «Body surface: chest (left)».
  const nameOf = (id: string) => {
    const surface = parseSurface(id);
    return surface ? surfaceName(surface.area, surface.side) : parts.get(id)?.name ?? '';
  };
  const arabicNameOf = (id: string) => {
    const labels = (regions as unknown as { labels?: Record<string, string> } | null)?.labels ?? {};
    const surface = parseSurface(id);
    const sideAr = (side: string | null) => (side === 'right' ? ' – الجهة اليمنى' : side === 'left' ? ' – الجهة اليسرى' : '');
    if (surface) return `${labels[surface.area] ?? surface.area}${sideAr(surface.side)}`;
    const part = parts.get(id);
    if (!part) return '';
    const known = (TERMS_AR as Record<string, string>)[part.name.toLowerCase().trim()];
    const area = regions?.[sex]?.[id];
    const place = area ? labels[area] : '';
    const side = sideOfName(part.name);
    // The pieces added on 2026-12-12 (nerves, facial and chewing muscles, thyroid, lung lobes) have their own Arabic names.
    if (known && (ORGAN_SYSTEMS.has(part.system) || part.system === 'skeletal' || part.source || !place)) return known;
    const kind = KIND_AR[part.system as SystemId];
    if (!place) return known ?? part.name;
    if (part.system === 'nervous' && area === 'brain') return known ?? 'جزء من الدماغ';
    return `${kind ? `${kind} ${kind === 'جزء من' ? '' : 'في '}` : ''}${place}${sideAr(side)}`.replace(/\s+/g, ' ').trim();
  };
  const sendSelection = (ids: string[], tapped?: string, language: Lang = lang) => {
    const chosen = ids.filter(id => nameOf(id));
    const shown = (id: string) => (language === 'ar' ? arabicNameOf(id) || nameOf(id) : nameOf(id));
    window.parent.postMessage(
      {
        type: 'HUMAN_ATLAS_SELECTION',
        id: tapped ?? chosen.at(-1) ?? '',
        // For the doctor: always the English names, as before.
        name: chosen.map(nameOf).join(SEPARATOR),
        names: chosen.map(nameOf),
        // The same parts in simple Arabic (2026-11-25).
        nameAr: chosen.map(arabicNameOf).join(SEPARATOR),
        namesAr: chosen.map(arabicNameOf),
        // For the patient (2026-12-12): the names in the app's language, for the chip above the chat box.
        displayName: chosen.map(shown).join(SEPARATOR),
        displayNames: chosen.map(shown),
        language,
        ids: chosen,
        count: chosen.length,
        sex,
      },
      '*'
    );
  };

  // The app's language changed (☰): the buttons and the names follow, and a selection is sent again so the chip above
  // the chat box shows the names in the new language.
  useEffect(() => {
    const onLanguage = (event: MessageEvent) => {
      const next = languageMessageOf(event.data);
      if (!next || next === lang) return;
      setLang(next);
      if (state.selected.length) sendSelection(state.selected, undefined, next);
    };
    window.addEventListener('message', onLanguage);
    return () => window.removeEventListener('message', onLanguage);
  });

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (isClearMessage(event.data)) {
        // A new chat («+»): every selection and the doctor's highlight go.
        setState(current => ({ ...current, selected: [], highlighted: [], highlightedAreas: [], isolate: false }));
        return;
      }
      const highlight = highlightOf(event.data);
      if (!highlight || !atlas) return;
      const map = regions?.[sex];
      let ids: string[];
      if (highlight.regions.length && map) {
        // By area, on either model: the parts of that area and side.
        ids = atlas.parts.filter(p => {
          const area = map[p.id];
          // Vessels are left out, except the ones the liver and the lungs are made of in this source.
          if (!area || (VESSEL.test(p.name) && !organExtras.has(p.id)) || p.system === 'integumentary') return false;
          const centreX = (p.bounds[0][0] + p.bounds[1][0]) / 2;
          const side = sideOfName(p.name) ?? (centreX > 0.03 ? 'left' : centreX < -0.03 ? 'right' : null);
          return highlight.regions.some(r => r.area === area && (r.side === 'both' || !side || r.side === side));
        }).map(p => p.id);
      } else {
        ids = highlight.parts.map(name => idsByName.get(name.toLowerCase())).filter((id): id is string => Boolean(id));
      }
      // The female model's skin also shows the area (its trunk and arms have no muscles to colour). Only areas of the
      // body surface: an organ (the liver) is shown in the organs view, and a toe by its bone.
      const areas = sex === 'female'
        ? highlight.regions.map(r => ({ ...r, area: SKIN_AREA[r.area] ?? '' })).filter(r => r.area && (r.area !== 'thigh' || !ids.length))
        : [];
      if (!ids.length && !areas.length) {
        setState(current => ({ ...current, highlighted: [], highlightedAreas: [] }));
        return;
      }
      // The view that holds the place (changed 2026-11-22, five views): the view the patient is in when it shows the
      // place; otherwise the muscles view when the place has a muscle, bone or tendon the patient can press (or a skin
      // area), then the organs, the bones, the vessels, and «كل شي» for anything else. Only what that view shows is
      // coloured (not the folds of the gut behind the belly wall).
      const shows = (view: Layer, id: string) => (LAYERS[sex][view].includes(parts.get(id)?.system as SystemId) || extraFor(view).has(id)) && !hiddenFor(view).includes(id);
      const candidates: Layer[] = [layer, 'muscles', 'organs', 'bones', 'vessels'];
      const nextLayer: Layer = (areas.length ? 'muscles' : null)
        ?? candidates.find(view => (view === layer ? ids.every(id => shows(view, id)) : ids.some(id => shows(view, id))) && ids.length > 0)
        ?? 'all';
      ids = ids.filter(id => shows(nextLayer, id));
      if (nextLayer !== layer) setLayer(nextLayer);
      // Front or back of the body.
      const zOf = (id: string) => { const b = parts.get(id)!.bounds; return (b[0][2] + b[1][2]) / 2; };
      const layerIds = atlas.parts.filter(p => shows(nextLayer, p.id)).map(p => p.id);
      const middle = layerIds.reduce((sum, id) => sum + zOf(id), 0) / Math.max(1, layerIds.length);
      const BACK = new Set(['upper_back', 'lower_back', 'buttock', 'calf', 'knee_back', 'thigh_back', 'heel', 'kidney', 'adrenal']);
      // The kidneys sit behind the gut: they are shown from the back.
      const back = highlight.regions.length && highlight.regions.every(r => BACK.has(r.area)) ? true : ids.length
        ? ids.reduce((sum, id) => sum + zOf(id), 0) / ids.length < middle - .03
        : areas.every(r => BACK.has(r.area));
      setState(current => ({ ...current, highlighted: ids, highlightedAreas: areas, visible: LAYERS[sex][nextLayer], extra: [...extraFor(nextLayer)], hidden: hiddenFor(nextLayer), tints: tintsFor(nextLayer), view: back ? 'back' : 'front', reset: current.reset + 1 }));
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [atlas, parts, idsByName, layer, regions, sex, organExtras, organTints, hiddenInOrgans, hiddenInVessels, withBrain]);

  // A tap colours a part and keeps the others (2026-11-20); a tap on a coloured part un-colours only that one. The
  // same for an area of the female model's skin.
  const choosePart = (id: string) => {
    if (!nameOf(id)) return;
    const next = state.selected.includes(id) ? state.selected.filter(other => other !== id) : [...state.selected, id];
    setState(current => ({ ...current, selected: next, isolate: false, rotate: false }));
    sendSelection(next, id);
  };
  const clearAll = () => {
    setState(current => ({ ...current, selected: [], highlighted: [], highlightedAreas: [], isolate: false }));
    sendSelection([]);
  };

  const chooseLayer = (next: Layer) => {
    if (next === layer) return;
    setLayer(next);
    // The organs' extra parts load only now. Changed 2026-11-20: the selected parts stay selected (and stay visible) in
    // the other view, so the patient can choose toes and then an organ.
    setState(current => ({ ...current, visible: LAYERS[sex][next], extra: [...extraFor(next)], hidden: hiddenFor(next), tints: tintsFor(next), reset: current.reset + 1 }));
  };
  // Male or female: the other model loads; the selection and highlight start empty (their parts are different).
  const chooseSex = (next: Sex) => {
    if (next === sex) return;
    try { localStorage.setItem(SEX_KEY, next); } catch { /* private mode: not remembered */ }
    setSex(next);
    setLayer('muscles');
    setState(initial(next));
    if (state.selected.length) sendSelection([]);
  };
  const flip = () => setState(current => ({ ...current, view: current.view === 'back' ? 'front' : 'back' }));
  const resetView = () => setState(current => ({ ...current, view: 'front', reset: current.reset + 1 }));

  return (
    <main className="studio patient-atlas" dir={lang === 'ar' ? 'rtl' : 'ltr'} lang={lang}>
      {atlas && (
        <AnatomyScene
          key={sex}
          atlas={atlas}
          sex={sex}
          state={{ ...state, inspectorOpen: false }}
          onSelect={choosePart}
          labelOf={id => (lang === 'ar' ? arabicNameOf(id) || nameOf(id) : nameOf(id))}
          onProgress={setProgress}
          onError={setError}
        />
      )}

      <div className="atlas-bar">
        <div className="atlas-stack">
          <div className="atlas-layers atlas-views" role="group" aria-label={ui.views}>
            {LAYER_ORDER.map(view => (
              <button key={view} type="button" aria-pressed={layer === view} onClick={() => chooseLayer(view)}>{ui.layers[view]}</button>
            ))}
          </div>
          {FEMALE_READY && (
            <div className="atlas-layers atlas-sex" role="group" aria-label={ui.sexLabel}>
              <button type="button" aria-pressed={sex === 'male'} onClick={() => chooseSex('male')}>{ui.male}</button>
              <button type="button" aria-pressed={sex === 'female'} onClick={() => chooseSex('female')}>{ui.female}</button>
            </div>
          )}
        </div>
        <div className="atlas-layers atlas-tools" role="group" aria-label={ui.controls}>
          <button type="button" onClick={flip} aria-label={ui.flipLabel}>
            <RefreshCw size={16} aria-hidden="true" />
            <span>{ui.flip}</span>
          </button>
          <button type="button" onClick={resetView} aria-label={ui.resetLabel}>
            <Maximize2 size={16} aria-hidden="true" />
            <span>{ui.reset}</span>
          </button>
          {(state.selected.length > 0 || (state.highlighted?.length ?? 0) > 0 || (state.highlightedAreas?.length ?? 0) > 0) && (
            <button type="button" onClick={clearAll} aria-label={ui.clearLabel}>
              <X size={16} aria-hidden="true" />
              <span>{ui.clear}</span>
            </button>
          )}
        </div>
      </div>

      {(!atlas || progress < 100) && !error && (
        <div className="atlas-loading" role="status">
          <i aria-hidden="true" />
          <span>{ui.loading} {atlas ? `${progress}%` : ''}</span>
        </div>
      )}

      {error && (
        <div className="atlas-loading atlas-error" role="alert">
          {error}
        </div>
      )}
    </main>
  );
}
