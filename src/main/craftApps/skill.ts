/**
 * The always-on Craft Apps skill.
 *
 * It is written into the app's internal Work data folder, never the user's
 * skill library, and the short guide is also injected into the Home system
 * prompt and every Work goal. The agent therefore knows the app vocabulary
 * without the user having to install or see a skill.
 */

import { promises as fs } from 'node:fs'
import { join } from 'node:path'

export const CRAFT_APPS_GUIDE = `# Craft Apps (built in, always on)

SelfImpulse can drive the installed ArtCraft Craft apps through their native CLIs. Prefer the real app over hand-writing an Office file:
- PowerPoint / PPT / PPTX / deck / slides -> create_presentation in Home, craft.presentation in Work. This uses DeckCraft when installed.
- Word / DOCX / report / letter / proposal -> create_document in Home, craft.document in Work. This uses WordCraft when installed.
- PDF -> create_pdf or convert_document in Home; craft.document with format pdf or craft_pdf / craft.pdf in Work. Use PdfCraft for merge, split, page ranges, rotation, text extraction, page images and redaction audits.
- Image / PSD -> craft_image / craft.image for inspection and conversion; use PhotoCraft commands through craft_app_run / craft.run for richer edits.
- Excel / XLSX / spreadsheet -> create_spreadsheet in Home; for richer native spreadsheet work use craft.apps then craft.run with GridCraft in Work.
- The matching Craft app procedure is returned with the tool result and is also installed as a hidden engine skill. Follow it in the same turn; do not wait for the user to ask for the skill.
- Image, vector, video, audio, PDF tools, CAD, texture, layout, UI design -> use craft_apps_list / craft_app_commands / craft_app_run in Home, or craft.apps / craft.commands / craft.run in Work.
Never claim an app is installed without checking the list. If it is missing, say exactly which app is missing and link its official page; do not invent output. Deliver a real file in the task workspace and name it in the final answer. Do not mention internal CLI names to the user unless they ask.`

export const CRAFT_APPS_SKILL = `---
name: craft-apps
description: Use installed ArtCraft Craft Apps to create real PPTX, DOCX, XLSX, PDF and creative deliverables.
when_to_use: When the user asks for a presentation, slide deck, Word document, spreadsheet, PDF, image, vector, video, audio, CAD, layout or other creative file.
---

# Craft Apps

The ArtCraft Craft apps are native tools with a shared automation surface: every UI action is a command with an id, and each app ships a CLI plus an MCP server. SelfImpulse connects to those CLIs directly. Use the app for the medium instead of writing a bare text file with the wrong extension.

## Choose the app

| Request | App | Preferred tool |
|---|---|---|
| PPT, PPTX, PowerPoint, deck, slides | DeckCraft | create_presentation / craft.presentation |
| DOCX, Word, report, letter, proposal | WordCraft | create_document / craft.document |
| PDF export of a document | WordCraft | create_pdf / convert_document / craft.document |
| XLSX, spreadsheet, budget, data table | GridCraft | create_spreadsheet; advanced edits with craft.run |
| Image edit, PSD, layers, mask | PhotoCraft | craft.image for info/convert; craft.run for command edits |
| Vector, SVG, logo, poster | VectorCraft | craft.run |
| Video timeline, film | FilmCraft | craft.run |
| RAW photo development, library | LightCraft | craft.run |
| PDF merge/split/secure | PdfCraft | craft.pdf |
| Motion graphics, VFX | EffectCraft | craft.run |
| 2D animation | AniCraft | craft.run |
| Page layout, brochure, magazine | DesignCraft | craft.run |
| UI design, prototype | FigCraft | craft.run |
| 3D texture painting | TextureCraft | craft.run |
| Procedural materials | MaterialCraft | craft.run |
| Audio recording, mixing, DAW | SoundCraft | craft.run |
| CAD, floor plan, drafting | CADCraft | craft.run |
| Learn/build software | Craft Anything | craft.run |

## Workflow

1. List apps first: craft_apps_list (Home) or craft.apps (Work). Never claim an app is installed if it is not in that list.
2. Use the high-level create tool when it fits. It handles the file name, real Office format and artifact registration.
3. For an edit the high-level tool does not cover, list the app's commands: craft_app_commands / craft.commands with a short query. Command ids and parameter help are the app's own vocabulary; never invent a command id.
4. Run the command with craft_app_run / craft.run. For editing an existing file, pass its path as input; for a new file, create it with the app's file.new command first. Save into the task workspace.
5. Inspect the result when the app supports info (craft_app_info / craft.info). Report the real file and what changed.

## DeckCraft specifics

A deck is built from commands. The high-level tool emits this order:
- file.new (optional theme)
- slide.new with layout titleOnly and the title
- insert.textBox for a subtitle when one is provided
- slide.new for each content slide with layout titleAndContent, title and body (newline-separated bullets)
- slide.notes for speaker notes on the current slide
- design.headerFooter for slide numbers and a footer
- save the .pptx inside artifacts/

For custom slides, valid layouts include title, titleAndContent, sectionHeader, twoContent, comparison, titleOnly, blank, contentWithCaption and pictureWithCaption. Content slides need one idea each: a title that carries the point and three to five short lines. Never paste a report into a slide.

## WordCraft specifics

WordCraft converts Markdown to real DOCX and PDF with its own layout engine. The high-level document tool writes Markdown, converts it, and registers the DOCX/PDF. Use craft.run for edits that need WordCraft command ids (styles, references, track changes, tables). Its CLI supports a JSON script for longer command batches.

## GridCraft specifics

GridCraft's CLI uses --out instead of --save and supports eval, cat, run and commands --search. Use real numbers for numeric cells and formulas for totals. Use craft.commands with query "chart" or "table" before building advanced sheets; do not guess command ids.

## Failure rules

- If the app is not installed, the tool returns craft_app_not_installed. Tell the user which app is missing and the official install page from getartcraft.com/apps. Do not claim the file was made.
- If the CLI returns an error, report the real error and try one sensible alternative; never fabricate the delivered file.
- Keep all input and output paths inside the task workspace. The bridge rejects paths outside it.
`

/**
 * Per-app procedure briefs. These are returned with every successful tool call
 * (so the model receives the operating procedure at the moment it uses the
 * tool) and written as hidden engine skills for retrieval.
 */
export const CRAFT_APP_SKILLS: Record<string, { name: string; description: string; whenToUse: string; body: string }> = {
  deckcraft: {
    name: 'craft-deckcraft',
    description: 'Build a real PowerPoint .pptx with DeckCraft command workflows and verify the saved deck.',
    whenToUse: 'When the user asks for a presentation, PPT, PPTX, slide deck or slides.',
    body: `# DeckCraft

Build the story first, then the file. One idea per slide; a title that carries the point; three to five short bullets, not paragraphs.

Preferred path: call create_presentation / craft.presentation with a title, subtitle and 1-30 slides. It creates a title slide, content slides, speaker notes and a footer, then saves a real .pptx under artifacts/.

For custom work, inspect craft_app_commands / craft.commands with query "slide" or "design". Common commands:
- slide.new {layout, title, body}
- slide.notes {text}
- insert.textBox {rect, text}
- design.headerFooter {slideNumber, footer, footerText}
- file.export {path, format}

Layouts: title, titleAndContent, sectionHeader, twoContent, comparison, titleOnly, blank, contentWithCaption, pictureWithCaption. Never invent a command id or parameter; the CLI rejects it. Verify the saved file with craft_app_info / craft.info and report its real path.`
  },
  wordcraft: {
    name: 'craft-wordcraft',
    description: 'Create real DOCX/PDF documents with WordCraft from Markdown, with correct headings and structure.',
    whenToUse: 'When the user asks for a Word document, DOCX, report, letter, proposal or a PDF export of a document.',
    body: `# WordCraft

Create the document with create_document / craft.document from Markdown. Use headings, short paragraphs, real lists and tables. One idea per section; no filler, no emoji decoration, no fabricated citations.

WordCraft converts Markdown into a real DOCX with its own layout engine and can export PDF. For edits that need native commands, use craft_app_commands / craft.commands with query "format" or "table" and then craft_app_run / craft.run. The CLI supports a JSON script for long command batches.

Verify with craft_app_info / craft.info (pages, paragraphs) and name the exact file in the final answer.`
  },
  pdfcraft: {
    name: 'craft-pdfcraft',
    description: 'Inspect, edit, combine, split, extract or render PDFs with PdfCraft and verify page structure.',
    whenToUse: 'When the user asks to merge, split, extract pages, rotate, delete pages, render a page, inspect a PDF or audit redactions.',
    body: `# PdfCraft

Use craft_pdf / craft.pdf for PDF operations. Operations:
- info: page count, page sizes, metadata, encryption, PDF/A or PDF/UA declarations
- text: reading-order text, optionally one page
- render: one page to PNG/JPG/TIF/PAM
- edit: rotate/delete/move pages and set title/author
- combine: merge PDFs with bookmarks
- extract: selected page ranges into a new PDF
- split: every N pages or before selected pages
- audit: find faux redactions

All paths stay inside the task workspace. Page numbers in edit refer to the document after earlier operations in that same call. Verify the output with info before claiming success.`
  },
  photocraft: {
    name: 'craft-photocraft',
    description: 'Convert and inspect images with PhotoCraft, and run native image-edit commands when needed.',
    whenToUse: 'When the user asks to convert, inspect, resize or edit an image, PSD or layered image file.',
    body: `# PhotoCraft

Use craft_image / craft.image for convert and info. Conversions infer the format from the output extension; pass quality for JPEG/WebP and pdfPages when importing a PDF.

For editing, inspect craft_app_commands / craft.commands with query "image" or "layer" and run the native command ids with craft_app_run / craft.run. Do not invent command ids. Keep the original input untouched unless the user explicitly asks for an in-place edit; write a new output in artifacts/.

Verify with info and report the real output path.`
  },
  gridcraft: {
    name: 'craft-gridcraft',
    description: 'Create and edit XLSX spreadsheets with GridCraft, real formulas and charts.',
    whenToUse: 'When the user asks for a spreadsheet, XLSX, budget, tracker or data table.',
    body: `# GridCraft

Use create_spreadsheet for tabular deliverables. For native workbook work, inspect craft_app_commands / craft.commands with queries "sheet", "chart", "table" or "format" and run the ids with craft_app_run / craft.run. GridCraft saves with --out. Put numbers in numeric cells and use formulas for totals. Verify the workbook with craft_app_info / craft.info.`
  },
  vectorcraft: {
    name: 'craft-vectorcraft',
    description: 'Create and export vector artwork, SVG, PDF and poster layouts with VectorCraft.',
    whenToUse: 'When the user asks for a logo, icon, poster, SVG, vector illustration or print artwork.',
    body: `# VectorCraft

Use craft.run with VectorCraft for vector work. First discover the command vocabulary with craft.commands (queries: "path", "shape", "type", "export"). Artboards and shapes are real objects; export with the app's SVG/PDF/PNG command rather than writing markup by hand.

Keep the artboard size and output format explicit. Verify the exported file exists and report its path. Do not claim a vector file was made unless the CLI returned success.`
  },
  filmcraft: {
    name: 'craft-filmcraft',
    description: 'Edit video on a FilmCraft timeline and export a real movie file.',
    whenToUse: 'When the user asks to edit, trim, sequence, caption or export video.',
    body: `# FilmCraft

Use craft.commands with queries "timeline", "clip", "export" to discover the current command ids, then craft.run to execute them. Build a timeline from source clips, keep the edit deterministic, and export to a real video file in artifacts/.

Verify the exported file with craft.info when FilmCraft exposes media info. Never describe a video that was not rendered.`
  },
  effectcraft: {
    name: 'craft-effectcraft',
    description: 'Build motion-graphics and VFX compositions in EffectCraft and render them.',
    whenToUse: 'When the user asks for motion graphics, animated titles or visual effects.',
    body: `# EffectCraft

Discover composition, layer, keyframe and render commands with craft.commands (queries: "comp", "layer", "keyframe", "render"), then execute with craft.run. Keep animation timing explicit and render a real output file.

Verify the output with craft.info or a file stat before reporting it.`
  },
  anicraft: {
    name: 'craft-anicraft',
    description: 'Create 2D vector animation with AniCraft timelines and export it.',
    whenToUse: 'When the user asks for 2D animation, cartoon motion, tweening or an animated GIF/video.',
    body: `# AniCraft

Use craft.commands for layer/tween/timeline/export ids and craft.run to build the animation. Set the stage size, frame rate and duration explicitly. Export a real GIF or video into artifacts/.

Report the format and duration only after the CLI succeeds.`
  },
  soundcraft: {
    name: 'craft-soundcraft',
    description: 'Record, edit and mix audio with SoundCraft and export a real audio file.',
    whenToUse: 'When the user asks to edit audio, mix tracks, remove silence or export a podcast/voiceover.',
    body: `# SoundCraft

Use craft.commands with queries "track", "clip", "mix", "export" and craft.run to edit the session. Keep source audio untouched; write a new output in artifacts/. Export WAV/MP3/FLAC only when the engine reports success, then verify the file.`
  },
  lightcraft: {
    name: 'craft-lightcraft',
    description: 'Organize photos and develop RAW files with LightCraft, then export rendered images.',
    whenToUse: 'When the user asks for RAW development, photo culling, a contact sheet or batch photo export.',
    body: `# LightCraft

Use craft.commands for catalog/develop/export ids and craft.run. Preserve originals; write rendered outputs to artifacts/. For a batch, keep the folder scope explicit and verify the exported count.`
  },
  designcraft: {
    name: 'craft-designcraft',
    description: 'Lay out brochures, magazines and publications with DesignCraft and export print files.',
    whenToUse: 'When the user asks for page layout, a brochure, magazine spread, booklet or print-ready PDF.',
    body: `# DesignCraft

Use craft.commands for page/frame/text/export ids and craft.run. Build a real page hierarchy with threaded text, then export a PDF/PNG into artifacts/. Verify page count and output bytes before reporting.`
  },
  figcraft: {
    name: 'craft-figcraft',
    description: 'Design interface screens and prototypes with FigCraft and export them.',
    whenToUse: 'When the user asks for UI screens, app wireframes, a prototype or design-system frames.',
    body: `# FigCraft

Use craft.commands for frame/component/text/export ids and craft.run. Name frames for the screen they represent, keep components reusable, and export a real PNG/SVG/PDF. Report the screen list and output path.`
  },
  texturecraft: {
    name: 'craft-texturecraft',
    description: 'Paint 3D textures in TextureCraft and export PBR texture sets.',
    whenToUse: 'When the user asks for 3D textures, PBR maps, a material texture set or texture painting.',
    body: `# TextureCraft

Use craft.commands for layer/brush/export ids and craft.run. Paint on the texture set, then export the required PBR maps into artifacts/. Verify each exported map and report the set.`
  },
  materialcraft: {
    name: 'craft-materialcraft',
    description: 'Build procedural material graphs in MaterialCraft and export the result.',
    whenToUse: 'When the user asks for a procedural material, shader graph or PBR material.',
    body: `# MaterialCraft

Use craft.commands for node/graph/export ids and craft.run. Keep the graph deterministic and export the material maps or graph into artifacts/. Verify the output files before reporting.`
  },
  cadcraft: {
    name: 'craft-cadcraft',
    description: 'Draw precise CAD plans and technical drawings in CADCraft and export them.',
    whenToUse: 'When the user asks for a floor plan, technical drawing, dimensions, DXF or CAD drafting.',
    body: `# CADCraft

Use craft.commands for draw/dimension/layer/export ids and craft.run. Work at real units, label dimensions, and export DXF/PDF/SVG into artifacts/. Verify the file and report units and format.`
  },
  'craft-anything': {
    name: 'craft-craft-anything',
    description: 'Explore and reproduce software with Craft Anything, producing a runnable project.',
    whenToUse: 'When the user asks to understand how an app works or build a small version of it.',
    body: `# Craft Anything

Use craft.commands to discover the project/build/export ids and craft.run to create or modify the project. Keep the project inside the task workspace and verify the build or output before claiming it runs.`
  }
}

export function craftSkillBrief(appId: string): string {
  const skill = CRAFT_APP_SKILLS[appId]
  if (!skill) return ''
  return `\n\nSkill loaded: ${skill.name}\n${skill.body}`
}

export async function installCraftSkill(skillsRoot: string): Promise<void> {
  const dir = join(skillsRoot, 'craft-apps')
  await fs.mkdir(dir, { recursive: true })
  await fs.writeFile(join(dir, 'SKILL.md'), CRAFT_APPS_SKILL, 'utf8')
  for (const skill of Object.values(CRAFT_APP_SKILLS)) {
    const target = join(skillsRoot, skill.name)
    await fs.mkdir(target, { recursive: true })
    const document = [
      '---',
      `name: ${skill.name}`,
      `description: ${skill.description}`,
      `when_to_use: ${skill.whenToUse}`,
      '---',
      '',
      skill.body,
      ''
    ].join('\n')
    await fs.writeFile(join(target, 'SKILL.md'), document, 'utf8')
  }
}
