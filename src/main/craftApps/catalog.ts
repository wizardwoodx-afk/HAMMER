/**
 * The ArtCraft Craft Apps catalogue.
 *
 * These are external native tools. SelfImpulse does not bundle them or pretend
 * they are shipped: it discovers the official CLI each app ships, then lets the
 * agent use the same commands the app's own UI uses. The catalogue is the one
 * place that knows binary names, install locations and the CLI's save flag.
 */

export type CraftAppId =
  | 'photocraft'
  | 'vectorcraft'
  | 'filmcraft'
  | 'lightcraft'
  | 'pdfcraft'
  | 'effectcraft'
  | 'anicraft'
  | 'designcraft'
  | 'figcraft'
  | 'texturecraft'
  | 'materialcraft'
  | 'soundcraft'
  | 'wordcraft'
  | 'deckcraft'
  | 'cadcraft'
  | 'gridcraft'
  | 'craft-anything'

export interface CraftAppDefinition {
  id: CraftAppId
  name: string
  /** Official CLI names, tried in order (some apps changed spelling). */
  cliNames: string[]
  category: string
  /** One sentence written for the model: when this app is the right tool. */
  purpose: string
  outputExtensions: string[]
  /** `run` output flag. GridCraft uses `--out`; the others use `--save`. */
  saveFlag: string
  homepage: string
  /** Longer user-facing install hint when the CLI is missing. */
  installHint: string
  keywords: string[]
}

const APP_HOST = 'https://getartcraft.com/apps'

export const CRAFT_APPS: readonly CraftAppDefinition[] = [
  {
    id: 'deckcraft',
    name: 'DeckCraft',
    cliNames: ['deckcraft-cli'],
    category: 'Presentations',
    purpose: 'Create and edit real PowerPoint .pptx decks with slides, themes, notes, charts and shapes.',
    outputExtensions: ['.pptx', '.deckcraft', '.pdf'],
    saveFlag: '--save',
    homepage: `${APP_HOST}/deckcraft`,
    installHint: 'Install DeckCraft from the ArtCraft Launcher or getartcraft.com/apps/deckcraft, then retry.',
    keywords: ['ppt', 'pptx', 'powerpoint', 'presentation', 'deck', 'slides', 'slide']
  },
  {
    id: 'wordcraft',
    name: 'WordCraft',
    cliNames: ['wordcraft-cli'],
    category: 'Documents',
    purpose: 'Create and edit real Word .docx documents, convert Markdown/HTML/ODT/RTF to DOCX or PDF.',
    outputExtensions: ['.docx', '.pdf', '.odt', '.rtf', '.html', '.md', '.txt'],
    saveFlag: '--save',
    homepage: `${APP_HOST}/wordcraft`,
    installHint: 'Install WordCraft from the ArtCraft Launcher or getartcraft.com/apps/wordcraft, then retry.',
    keywords: ['word', 'docx', 'document', 'report', 'letter', 'resume', 'cv', 'contract']
  },
  {
    id: 'gridcraft',
    name: 'GridCraft',
    cliNames: ['gridcraft-cli'],
    category: 'Spreadsheets',
    purpose: 'Create and edit .xlsx spreadsheets, formulas, charts, tables and data analysis.',
    outputExtensions: ['.xlsx', '.csv', '.pdf'],
    saveFlag: '--out',
    homepage: `${APP_HOST}/gridcraft`,
    installHint: 'Install GridCraft from the ArtCraft Launcher or getartcraft.com/apps/gridcraft, then retry.',
    keywords: ['excel', 'xlsx', 'spreadsheet', 'sheet', 'budget', 'tracker', 'data', 'csv']
  },
  {
    id: 'photocraft',
    name: 'PhotoCraft',
    cliNames: ['photocraft-cli'],
    category: 'Images',
    purpose: 'Edit images with layers, masks, selection, text and real PSD files.',
    outputExtensions: ['.psd', '.png', '.jpg', '.jpeg', '.tiff', '.webp'],
    saveFlag: '--save',
    homepage: `${APP_HOST}/photocraft`,
    installHint: 'Install PhotoCraft from the ArtCraft Launcher or getartcraft.com/apps/photocraft, then retry.',
    keywords: ['image', 'photo', 'edit image', 'psd', 'photoshop', 'retouch', 'mask', 'layer']
  },
  {
    id: 'vectorcraft',
    name: 'VectorCraft',
    cliNames: ['vectorcraft-cli'],
    category: 'Vector illustration',
    purpose: 'Create vector illustrations and SVG/PDF artwork with paths, shapes and live appearance.',
    outputExtensions: ['.svg', '.pdf', '.png'],
    saveFlag: '--save',
    homepage: `${APP_HOST}/vectorcraft`,
    installHint: 'Install VectorCraft from the ArtCraft Launcher or getartcraft.com/apps/vectorcraft, then retry.',
    keywords: ['vector', 'illustration', 'svg', 'logo', 'icon', 'poster', 'illustrator']
  },
  {
    id: 'filmcraft',
    name: 'FilmCraft',
    cliNames: ['filmcraft-cli'],
    category: 'Video',
    purpose: 'Edit video on a multi-track timeline, with colour, transitions and audio.',
    outputExtensions: ['.mp4', '.mov', '.mkv', '.webm'],
    saveFlag: '--save',
    homepage: `${APP_HOST}/filmcraft`,
    installHint: 'Install FilmCraft from the ArtCraft Launcher or getartcraft.com/apps/filmcraft, then retry.',
    keywords: ['video', 'film', 'movie', 'edit video', 'timeline', 'premiere']
  },
  {
    id: 'lightcraft',
    name: 'LightCraft',
    cliNames: ['lightcraft-cli'],
    category: 'Photography',
    purpose: 'Organize a photo library and develop RAW files with non-destructive adjustments.',
    outputExtensions: ['.jpg', '.jpeg', '.tiff', '.png', '.dng'],
    saveFlag: '--save',
    homepage: `${APP_HOST}/lightcraft`,
    installHint: 'Install LightCraft from the ArtCraft Launcher or getartcraft.com/apps/lightcraft, then retry.',
    keywords: ['raw', 'photo library', 'lightroom', 'develop', 'catalog', 'photography']
  },
  {
    id: 'pdfcraft',
    name: 'PdfCraft',
    cliNames: ['pdfcraft-cli'],
    category: 'PDF',
    purpose: 'Read, organize, combine, split, annotate and secure PDF files.',
    outputExtensions: ['.pdf'],
    saveFlag: '--save',
    homepage: `${APP_HOST}/pdfcraft`,
    installHint: 'Install PdfCraft from the ArtCraft Launcher or getartcraft.com/apps/pdfcraft, then retry.',
    keywords: ['pdf', 'merge pdf', 'split pdf', 'compress pdf', 'secure pdf', 'acrobat']
  },
  {
    id: 'effectcraft',
    name: 'EffectCraft',
    cliNames: ['effectcraft-cli'],
    category: 'Motion graphics',
    purpose: 'Build motion-graphics compositions, effects and animated titles.',
    outputExtensions: ['.mp4', '.mov', '.png', '.gif'],
    saveFlag: '--save',
    homepage: `${APP_HOST}/effectcraft`,
    installHint: 'Install EffectCraft from the ArtCraft Launcher or getartcraft.com/apps/effectcraft, then retry.',
    keywords: ['motion graphics', 'vfx', 'after effects', 'effect', 'animation', 'compositing']
  },
  {
    id: 'anicraft',
    name: 'AniCraft',
    cliNames: ['anicraft-cli'],
    category: '2D animation',
    purpose: 'Create 2D vector animation with layers, tweens and a timeline.',
    outputExtensions: ['.mp4', '.gif', '.svg', '.png'],
    saveFlag: '--save',
    homepage: `${APP_HOST}/anicraft`,
    installHint: 'Install AniCraft from the ArtCraft Launcher or getartcraft.com/apps/anicraft, then retry.',
    keywords: ['2d animation', 'animate', 'cartoon', 'tween', 'motion', 'gif']
  },
  {
    id: 'designcraft',
    name: 'DesignCraft',
    cliNames: ['designcraft-cli'],
    category: 'Page layout',
    purpose: 'Lay out magazines, brochures and multi-page publications with threaded text.',
    outputExtensions: ['.pdf', '.png', '.idml'],
    saveFlag: '--save',
    homepage: `${APP_HOST}/designcraft`,
    installHint: 'Install DesignCraft from the ArtCraft Launcher or getartcraft.com/apps/designcraft, then retry.',
    keywords: ['layout', 'brochure', 'magazine', 'publication', 'indesign', 'flyer', 'booklet']
  },
  {
    id: 'figcraft',
    name: 'FigCraft',
    cliNames: ['figcraft-cli'],
    category: 'Interface design',
    purpose: 'Design interfaces and prototypes with frames, auto layout and components.',
    outputExtensions: ['.fig', '.png', '.svg', '.pdf'],
    saveFlag: '--save',
    homepage: `${APP_HOST}/figcraft`,
    installHint: 'Install FigCraft from the ArtCraft Launcher or getartcraft.com/apps/figcraft, then retry.',
    keywords: ['figma', 'ui design', 'ux', 'prototype', 'interface', 'app design', 'wireframe']
  },
  {
    id: 'texturecraft',
    name: 'TextureCraft',
    cliNames: ['texturecraft-cli'],
    category: '3D textures',
    purpose: 'Paint 3D textures and export PBR texture sets.',
    outputExtensions: ['.png', '.jpg', '.tiff', '.exr'],
    saveFlag: '--save',
    homepage: `${APP_HOST}/texturecraft`,
    installHint: 'Install TextureCraft from the ArtCraft Launcher or getartcraft.com/apps/texturecraft, then retry.',
    keywords: ['texture', '3d texture', 'pbr', 'substance painter', 'uv', 'material map']
  },
  {
    id: 'materialcraft',
    name: 'MaterialCraft',
    cliNames: ['materialcraft-cli'],
    category: '3D materials',
    purpose: 'Build node-based procedural materials and export material graphs.',
    outputExtensions: ['.png', '.jpg', '.exr', '.mtl'],
    saveFlag: '--save',
    homepage: `${APP_HOST}/materialcraft`,
    installHint: 'Install MaterialCraft from the ArtCraft Launcher or getartcraft.com/apps/materialcraft, then retry.',
    keywords: ['material', 'procedural', 'node graph', 'substance designer', 'shader', 'pbr']
  },
  {
    id: 'soundcraft',
    name: 'SoundCraft',
    cliNames: ['soundcraft-cli'],
    category: 'Audio',
    purpose: 'Record, edit and mix audio on a digital audio workstation timeline.',
    outputExtensions: ['.wav', '.mp3', '.flac', '.ogg', '.aiff'],
    saveFlag: '--save',
    homepage: `${APP_HOST}/soundcraft`,
    installHint: 'Install SoundCraft from the ArtCraft Launcher or getartcraft.com/apps/soundcraft, then retry.',
    keywords: ['audio', 'sound', 'music', 'daw', 'mix', 'record', 'podcast', 'voiceover']
  },
  {
    id: 'cadcraft',
    name: 'CADCraft',
    cliNames: ['cadcraft-cli'],
    category: 'CAD',
    purpose: 'Draw technical plans and CAD drafting with dimensions and layers.',
    outputExtensions: ['.dwg', '.dxf', '.pdf', '.svg'],
    saveFlag: '--save',
    homepage: `${APP_HOST}/cadcraft`,
    installHint: 'Install CADCraft from the ArtCraft Launcher or getartcraft.com/apps/cadcraft, then retry.',
    keywords: ['cad', 'drafting', 'floor plan', 'blueprint', 'autocad', 'technical drawing', 'dxf']
  },
  {
    id: 'craft-anything',
    name: 'Craft Anything',
    cliNames: ['craft-anything-cli', 'craftanything-cli'],
    category: 'Software',
    purpose: 'Explore how existing software works and build your own version of it.',
    outputExtensions: ['.html', '.js', '.ts', '.py', '.zip'],
    saveFlag: '--save',
    homepage: `${APP_HOST}/craft-anything`,
    installHint: 'Install Craft Anything from the ArtCraft Launcher or getartcraft.com/apps/craft-anything, then retry.',
    keywords: ['software', 'build app', 'clone app', 'learn code', 'craft anything']
  }
]

export function craftApp(id: string): CraftAppDefinition | undefined {
  return CRAFT_APPS.find((app) => app.id === id)
}

export function craftAppNames(): string[] {
  return CRAFT_APPS.map((app) => app.name)
}
