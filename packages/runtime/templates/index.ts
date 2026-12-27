import type { Graph, ProjectUnit } from '@nodarium/types';
import { substrates, withSubstrate } from './substrate';

export {
  type Substrate,
  type SubstrateKind,
  substrateKinds,
  substrates,
  withSubstrate
} from './substrate';

export type TemplateCategory = 'Plants' | 'Mushrooms';

export type Template = {
  /** The file name of the template, it is imported on its own from `@nodarium/runtime/templates/<id>` */
  id: string;
  name: string;
  category: TemplateCategory;
  /** The unit the app shows lengths in, the graph stores meters either way */
  unit: ProjectUnit;
  /** The species a plant template models, as `docs/PLANT_TEMPLATES.md` names it */
  species?: string;
  /** One line on how the graph builds it */
  notes?: string;
  /** The topic of `nodarium docs` that describes the template in full */
  doc?: 'plant-templates' | 'myzel';
  /** The graph is shared by everyone who loads it, clone it before changing it */
  load: () => Promise<Graph>;
};

export const templateCategories: TemplateCategory[] = ['Plants', 'Mushrooms'];

type About = { species?: string; notes: string };

// from the template sections of docs/PLANT_TEMPLATES.md and the table of docs/MYZEL.md
const ABOUT: Record<string, About> = {
  fern: {
    species: 'Nephrolepis exaltata (Boston fern)',
    notes: '20–36 fronds from a spiral at the golden angle, arched by gravity, each with 92 '
      + 'flat pinnae in two ranks. Young and upright or wide and arching by seed.'
  },
  agave: {
    species: 'Agave americana (century plant)',
    notes:
      'A rosette of 13–24 toothed leaves on two spirals. A leaf comes up in the cone, grows and '
      + 'lies down as it gets old, so the rosette opens while it grows.'
  },
  grass: {
    species: 'Cenchrus purpurascens (fountain grass)',
    notes: '22 arching culms, a plume of 500 bristles at the top of each and 36–54 leaf '
      + 'blades at its base.'
  },
  palm: {
    species: 'Cocos nucifera (coconut palm)',
    notes:
      'A leaning trunk with 23–31 fronds at the golden angle in its top, each with 170 narrow, '
      + 'folded leaflets.'
  },
  sapling: {
    species: 'Betula pendula (silver birch), young tree',
    notes:
      'A straight trunk with 11–19 branches at the golden angle that carry long, thin twigs hanging like '
      + 'strings, birch leaves from a node group, one habit per seed from narrow and steep to broad and '
      + 'weeping.'
  },
  lavender: {
    species: 'Lavandula angustifolia (English lavender)',
    notes: '11–18 woody stems from a spiral, each with up to 4 upright flower stems of '
      + 'linear leaves and a spike of 90 buds and open flowers, and a short leafy side shoot.'
  },
  sage: {
    species: 'Salvia officinalis (common sage)',
    notes: '7–11 woody stems from a spiral, each with 5–8 shoots of opposite, decussate leaf '
      + 'pairs.'
  },
  bamboo: {
    species: 'Phyllostachys aurea (golden bamboo)',
    notes:
      '6–14 jointed culms with 20–30 branches in pairs at their upper nodes, each with branchlets '
      + 'that end in 3–5 leaves.'
  },
  'lady-fern': {
    species: 'Athyrium filix-femina (lady fern)',
    notes: 'A shuttlecock of 10–18 arching, lanceolate fronds on a spiral, 20–25 pairs of pinnae '
      + 'each with toothed pinnules side by side. The fronds unroll one after another.'
  },
  maidenhair: {
    species: 'Adiantum raddianum (delta maidenhair)',
    notes: '10–25 wiry fronds arched into a mound, a deltate, 3-pinnate blade on the upper half of '
      + 'each.'
  },
  daisy: {
    species: 'Bellis perennis (common daisy)',
    notes: '3–8 scapes over a rosette of 12–26 veined, spoon-shaped leaves, on each tip a bud or '
      + 'a head with a domed disc, two rings of rays and a cup of bracts.'
  },
  horsetail: {
    species: 'Equisetum arvense (field horsetail)',
    notes: 'A colony of 6–15 shoots that come up one after another, each with 18 nodes: a sheath '
      + 'with dark teeth and, above the lowest fifth, a whorl of 9 branches. Low and open or '
      + 'tall and dense by seed.'
  },
  'devils-backbone': {
    species: 'Euphorbia tithymaloides (zigzag plant)',
    notes: '5–10 stems zigzagged by trunk_kink that come up one after another, an ovate leaf on '
      + 'the outer side of every kink, pink cyathia on the tips of the oldest. A low bush or a tall '
      + 'open plant by seed.'
  },
  knotweed: {
    species: 'Reynoutria japonica (Japanese knotweed)',
    notes: '4–10 nodding, jointed canes that zigzag, a swollen node every 11 cm, a large leaf and '
      + 'a branch of hanging leaves at the nodes above its bare foot, fluffy panicles last.'
  },
  'wild-carrot': {
    species: "Daucus carota (Queen Anne's lace)",
    notes: 'A main stem with 3–7 branches, a leaf under each, and a dense umbel on every tip: a '
      + "bud, an open disc of lace or a bird's nest by its age."
  },
  dandelion: {
    species: 'Taraxacum officinale (common dandelion)',
    notes: 'A taproot, a rosette of 8–18 runcinate leaf_surface leaves on a spiral, 3–10 scapes '
      + 'that curve up, each with its own phase: a bud, an open head of 200–250 ligules, a closed '
      + 'head, a clock of 110 baked seeds that fly off. A habit per seed, from lawn to meadow.'
  },
  yarrow: {
    species: 'Achillea millefolium (common yarrow)',
    notes: '1–3 upright stems with feathery leaves of paths, flat-topped clusters of small white '
      + 'heads on a broad plate of tables at the tips of the stem and of side stalks.'
  },
  'woodland-strawberry': {
    species: 'Fragaria vesca (woodland strawberry)',
    notes: 'A rosette of three-part leaves with serrated edges and branching veins. White flowers '
      + 'and buds rise above the leaves, with one to three berries on curved stalks.'
  },
  mullein: {
    species: 'Verbascum thapsus (great mullein)',
    notes: 'A mound of 26–42 woolly leaf_surface leaves in one rosette, a stem of 0.9–2.1 m with '
      + 'clasping leaves and decurrent wings that shrink to the spike, and a spike of 200–260 bud '
      + 'clusters with a band of open flowers.'
  },
  plantain: {
    species: 'Plantago lanceolata (ribwort plantain)',
    notes: 'A rosette of 9–24 narrow, striped leaves and 4–14 scapes, each with a spike '
      + 'that flowers from the base up, a ring of anthers between its brown and green part.'
  },
  'champignon-groomed': { notes: 'The Stipe, Cap, Gills and Veil groups, grown by time.' },
  'fly-agaric': {
    notes: 'One fruit body, from a white egg to a flat cap, on a stout '
      + 'stipe that swells into a bulb with scaly girdles, with the Cuticle and Volva groups.'
  },
  porcini: {
    notes: 'The Stipe and Cap groups, a Pores group instead of the Gills and a Reticulation net on '
      + 'the stipe.'
  },
  shiitake: {
    notes: 'Two to six fruit bodies of their own age on short stipes that lean out and turn up, '
      + 'with the Gills and Cuticle groups, no veil.'
  },
  'shaggy-inkcap': {
    notes: 'Three to seven stipes of their own age, with the Gills, Cuticle and Ring groups.'
  },
  chanterelle: {
    notes: 'Four to nine stipes of their own age, ridges instead of gills, a Stipe base group.'
  },
  oyster: {
    notes: 'Four to eight stipes from one spot, each of its own age, their shell caps in tiers.'
  },
  'honey-fungus': {
    notes: 'Six to eleven stipes of their own age, with the Gills, Ring and Cuticle groups.'
  },
  'clouded-agaric': {
    species: 'Clitocybe nebularis',
    notes: 'Three to seven large, fleshy caps on short stout stipes, close together on an arc of '
      + 'a ring, each of its own age, with the Gills and Cuticle groups.'
  },
  'simple-mushroom': {
    species: 'Agaricus bisporus (button mushroom)',
    notes: 'A young button mushroom in 15 nodes, no groups: one cap of rays meshed straight by '
      + 'hyphae_to_mesh, lamellae on a reaction_diffusion pattern, a skirt for the torn veil, '
      + 'time opens the cap.'
  },
  'sulphur-tuft': { notes: 'Eight to fourteen thin stipes, like the honey fungus.' },
  'false-chanterelle': { notes: 'Like the chanterelle, with lamellae instead of ridges.' },
  'bitter-bolete': {
    notes: 'Like the porcini: a thick cushion of pores, white turning pink, and a coarse dark net '
      + 'of wide meshes on a club of a stipe, stout or long by seed.'
  }
};

// every template is imported on its own, so a bundler splits them into chunks of their own
function template(category: TemplateCategory) {
  type Load = () => Promise<{ default: unknown }>;
  return (id: string, name: string, unit: ProjectUnit, load: Load): Template => ({
    id,
    name,
    category,
    unit,
    ...(ABOUT[id] && { ...ABOUT[id], doc: category === 'Plants' ? 'plant-templates' : 'myzel' }),
    load: () => load().then((m) => m.default as Graph)
  });
}

const plant = template('Plants');
const mushroom = template('Mushrooms');

/** In the order of the project browser of the app */
export const templates: Template[] = [
  plant('default-plant', 'Default Plant', 'm', () => import('./default-plant.json')),
  plant('fern', 'Fern', 'cm', () => import('./fern.json')),
  plant('agave', 'Agave', 'm', () => import('./agave.json')),
  plant('grass', 'Ornamental Grass', 'cm', () => import('./grass.json')),
  plant('palm', 'Palm', 'm', () => import('./palm.json')),
  plant('sapling', 'Sapling', 'm', () => import('./sapling.json')),
  plant('lavender', 'Lavender', 'cm', () => import('./lavender.json')),
  plant('sage', 'Sage', 'cm', () => import('./sage.json')),
  plant('bamboo', 'Bamboo', 'm', () => import('./bamboo.json')),
  plant('lady-fern', 'Lady Fern', 'cm', () => import('./lady-fern.json')),
  plant('maidenhair', 'Maidenhair Fern', 'cm', () => import('./maidenhair.json')),
  plant('daisy', 'Daisy', 'cm', () => import('./daisy.json')),
  plant('horsetail', 'Field Horsetail', 'cm', () => import('./horsetail.json')),
  plant('devils-backbone', "Devil's Backbone", 'cm', () => import('./devils-backbone.json')),
  plant('knotweed', 'Japanese Knotweed', 'm', () => import('./knotweed.json')),
  plant('wild-carrot', 'Wild Carrot', 'cm', () => import('./wild-carrot.json')),
  plant('dandelion', 'Dandelion', 'cm', () => import('./dandelion.json')),
  plant('yarrow', 'Yarrow', 'cm', () => import('./yarrow.json')),
  plant(
    'woodland-strawberry',
    'Woodland Strawberry',
    'cm',
    () => import('./woodland-strawberry.json')
  ),
  plant('mullein', 'Great Mullein', 'm', () => import('./mullein.json')),
  plant('plantain', 'Ribwort Plantain', 'cm', () => import('./plantain.json')),
  mushroom('champignon-groomed', 'Champignon', 'cm', () => import('./champignon-groomed.json')),
  mushroom('fly-agaric', 'Fly agaric', 'cm', () => import('./fly-agaric.json')),
  mushroom('porcini', 'Porcini', 'cm', () => import('./porcini.json')),
  mushroom('shiitake', 'Shiitake', 'cm', () => import('./shiitake.json')),
  mushroom('shaggy-inkcap', 'Shaggy inkcap', 'cm', () => import('./shaggy-inkcap.json')),
  mushroom('chanterelle', 'Chanterelle', 'cm', () => import('./chanterelle.json')),
  mushroom(
    'false-chanterelle',
    'False chanterelle',
    'cm',
    () => import('./false-chanterelle.json')
  ),
  mushroom('oyster', 'Oyster mushroom', 'cm', () => import('./oyster.json')),
  mushroom('honey-fungus', 'Honey fungus', 'cm', () => import('./honey-fungus.json')),
  mushroom('clouded-agaric', 'Clouded agaric', 'cm', () => import('./clouded-agaric.json')),
  mushroom('simple-mushroom', 'Simple mushroom', 'cm', () => import('./simple-mushroom.json'))
];

/**
 * Templates the project browser doesn't list any more. They stay in the package for the
 * projects that load them, `loadTemplate()` finds them by their id
 */
export const unlistedTemplates: Template[] = [
  mushroom('sulphur-tuft', 'Sulphur tuft', 'cm', () => import('./sulphur-tuft.json')),
  mushroom('bitter-bolete', 'Bitter bolete', 'cm', () => import('./bitter-bolete.json'))
];

export type LoadTemplateOptions = {
  /** Puts the mushrooms on the substrate of `substrates[id]`, see `withSubstrate()` */
  substrate?: boolean;
};

export async function loadTemplate(id: string, options: LoadTemplateOptions = {}): Promise<Graph> {
  const template = [...templates, ...unlistedTemplates].find((t) => t.id === id);
  if (!template) throw new Error(`Unknown template "${id}"`);
  const graph = await template.load();
  if (!options.substrate) return graph;
  const substrate = substrates[id];
  if (!substrate) throw new Error(`The template "${id}" has no substrate`);
  return withSubstrate(graph, substrate);
}
