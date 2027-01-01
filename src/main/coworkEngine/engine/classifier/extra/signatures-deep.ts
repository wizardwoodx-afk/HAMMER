// ============================================================================
// SIGNATURES DEEP — deep binary format pack
// ----------------------------------------------------------------------------
// 102 ADDITIONAL magic signatures for formats the base registry
// (signatures.ts) and the long-tail pack (signatures-extra.ts) do not cover,
// organized in eight format families. Every byte pattern below was taken from
// the actual format specification cited in the family banner — no invented
// magic, no placeholder bytes. Weak single/double-byte magics (COFF machine
// words, a.out magic, ESP 0xE9, Intel-HEX ':10', FASTA '>') carry deliberately
// low specificity and follow the house precedent of extension-corroborated
// hints (see 'obj-vertex-hint' and 'intel-hex' in the base registries).
//
// Formats that CANNOT be expressed as a fixed-offset pattern are exported as
// documented special detectors at the bottom of this file, mirroring the
// detectPeSignature/detectDmgTrailer convention of signatures.ts:
//
//   isBinaryStl           84-byte header + u32 face-count arithmetic
//   detectIfcStep         STEP header + FILE_SCHEMA(('IFC…')) scan
//   isMbtiles             SQLite header + metadata/tiles table scan
//   isXps / is3mf         ZIP + required-part name scan
//   hasParquetFooter      PAR1 footer at EOF
//   looksLikeBson         int32 length + trailing 0x00 + type-byte check
//   looksLikeProtobufWire field-walk heuristic (documented LOW confidence)
//   looksLikeSafetensors  u64 header length + JSON brace window
//   isMbrPartitionTable   0x55AA + four sane 16-byte partition entries
//   isUefiImage           PE with EFI subsystem 10..13
//
// A second helper tier inspects fields BEHIND signatures the base registry
// already owns, feeding the pipeline's formatVersion / analyzer stages:
//
//   detectDwgVersion      AC10xx string -> AutoCAD release
//   tarHeaderChecksumValid POSIX ustar octal-checksum validation
//   isLevelDbLog          LevelDB 7-byte record-header structural check
//   inspectInesHeader     PRG/CHR banks + mapper nibbles (iNES 1.0)
//   inspectGameBoyHeader  title/CGB flag/cart type + header checksum (Pan Docs)
//   inspectGbaHeader      title/game code/maker/version (GBATEK)
//   listSfntTables        sfnt table directory walk (tag/checksum/offset)
//   detectBootImgHeader   Android boot v0-v2 size/address/page words
//
// Family coverage map (verified against BOTH existing registries first):
//   Fonts        sfnt 'true'/'typ1' dialects, MacBinary-wrapped font suitcases
//                (FFIL/LWFN type codes at MacBinary offset 65). TTF/OTF/TTC/
//                WOFF/WOFF2/EOT/PFB/PFA/BDF/PCF are already in the base.
//   Scientific   NumPy .npy, GenBank, NEXUS, FASTA/FASTQ probes, MGF, EDF(+),
//                Clustal, VTK-XML, AmiraMesh, NRRD, PDB records, CIF, SAM,
//                BAM, BCF2, CRAM3. NetCDF/HDF/FITS/DICOM/GRIB/BUFR/NIfTI/
//                MetaImage/SPSS/VTK-legacy are in the base packs.
//   CAD & 3D     COLLADA, USD crate (PXR-USDC), USDZ, 3MF, IGES start record,
//                ASCII FBX, binary-STL helper. DWG/DXF/STEP/STL-ASCII/glTF-
//                binary/PLY/Blender/FBX-binary are in the base packs.
//   GIS          GeoJSON roots, GML, OSM XML, MapInfo TAB, ERDAS HFA, KMZ,
//                LAS point cloud, E00, MIF + MBTiles helper. Shapefile/
//                GeoPackage/KML/GPX/JPEG2000 are in the base packs.
//   Database     Berkeley DB queue/recno/log access methods + big-endian
//                hash/btree, pickle protocols 2-5, R RData/RDS, MSF PDB,
//                BSON/safetensors helpers. SQLite/LevelDB/LMDB/Parquet/ORC/
//                Avro/Arrow/DBF are in the base packs.
//   Disk/system  cpio CRC variant, lzop, Android sparse + boot images, JFFS2,
//                zstd skippable frames, AppleSingle/AppleDouble, BinHex 4,
//                uuencode, yEnc, Ghost images + MBR/GPT helpers.
//   Firmware     UF2, DfuSe, Game Boy logo (32-byte prefix), GBA logo, Sega
//                Genesis, Wii WAD, TMR SEGA (two offsets), FDS, GCN/Wii disc
//                magics, PS-X EXE, ESP image, FDT blob, COFF/a.out, DVI,
//                Glulx, Blorb. ELF/iNES/N64/3DS/Doom/uImage/SREC are in the
//                base packs; SNES + AXP are documented-absent (no fixed magic).
//   Ebooks/docs  WinHelp, EPS binary-preview header, PSP PBP, LyX, VRML 2.0,
//                RDF Turtle, XPS helper. EPUB2-vs-3, MOBI/AZW, DJVU, CHM,
//                CBZ/CBR are base-pack territory (banner notes below).
//
// Verified-absent wishlist items (documented decisions, house style):
//   SketchUp .skp        — no stable documented magic (binary layout changes
//                          per release); extension + archive sniffing only.
//   ESRI .gdb            — a directory of proprietary tables, not one file.
//   SNES .sfc/.smc       — headerless cartridge images; score-based internal
//                          checksum heuristics only (out of scope for magic).
//   AXP firmware         — no verifiable published magic for this vendor blob.
//   MessagePack          — no magic byte; first-byte major-type overlap with
//                          countless binary formats makes a static entry
//                          worse than nothing (see risk-scanner banner style).
//   LevelDB .log         — record headers are CRC+len+type with no constant;
//                          CURRENT/MANIFEST pointer files are covered in base.
//   dfont / Mac resource — first u32 (data-fork offset 0x100) is byte-wise
//                          identical to the TTF magic 0x00010000; skip.
//   EPUB2 vs EPUB3       — same 'application/epub+zip' mimetype entry; the
//                          version lives in the (usually deflated) OPF
//                          <package version="…"> attribute.
//   CBZ/CBR              — plain ZIP/RAR of images; handled by the archive
//                          analyzer's stored-path sniffing.
//   Brotli               — RFC 7932 streams carry no magic by design.
//   RAW disk images      — byte-transparent; extension-only heuristic.
// ============================================================================

import type { MagicSignature, SignatureMatch } from './types';

// ---------------------------------------------------------------------------
// Local hex decode — deliberately NOT imported from ../signatures to keep
// this module free of value-import cycles (signatures.ts imports
// DEEP_SIGNATURES from here; a value import back would create a TDZ cycle
// when this file is the entry point).
// ---------------------------------------------------------------------------

function hexVal(code: number): number {
  if (code >= 48 && code <= 57) return code - 48;
  if (code >= 65 && code <= 70) return code - 55;
  return 0;
}

function hexToBytes(hex: string): Uint8Array {
  const clean = hex.replace(/[\s:,-]/g, '').toUpperCase();
  const out = new Uint8Array(clean.length >> 1);
  for (let i = 0; i + 1 < clean.length; i += 2) {
    const hi = hexVal(clean.charCodeAt(i));
    const lo = hexVal(clean.charCodeAt(i + 1));
    out[i >> 1] = (hi << 4) | lo;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Database — eight families, spec banners included
// ---------------------------------------------------------------------------

export const DEEP_SIGNATURES: readonly MagicSignature[] = [
  // =========================================================================
  // FONTS — Apple TrueType Reference Manual · ISO/IEC 14496-22 (Open Font
  // Format) · W3C WOFF 1.0/2.0 · MacBinary II spec (type code at offset 65).
  // The base registry already owns sfnt 1.0/OTTO/ttcf, WOFF, WOFF2, EOT,
  // PFB, PFA, BDF and PCF; the entries below add the dialect magics.
  // =========================================================================
  { id: 'sfnt-true', label: 'TrueType font (true dialect)', mime: 'font/ttf', structuralKind: 'font', offset: 0, hex: '74727565', extensions: ['ttf'], specificity: 0.88, formatFamily: 'sfnt', description: 'sfnt wrapper using the legacy Apple "true" version tag (0x74727565) instead of 1.0 — produced by older Apple tools and some font converters; TrueType outlines.' },
  { id: 'sfnt-typ1', label: 'Type 1 font (sfnt wrapper)', mime: 'application/x-font-typ1-sfnt', structuralKind: 'font', offset: 0, hex: '74797031', extensions: ['typ1', 'otf'], specificity: 0.9, formatFamily: 'sfnt', description: 'Adobe Type 1 outlines inside an sfnt container ("typ1" version tag, Apple AAT sfnt-wrapped Type 1 dialect used by Mac OS X data-fork fonts).' },
  { id: 'macbinary-font-suitcase', label: 'Font suitcase (MacBinary)', mime: 'application/x-macbinary-font', structuralKind: 'font', offset: 65, hex: '4646494C', extensions: ['suit', 'bin', 'dat'], specificity: 0.82, formatFamily: 'mac-font', description: 'MacBinary-wrapped classic font suitcase: the Finder file-type code "FFIL" sits at MacBinary header offset 65 (the suitcase body lives in the wrapped resource fork).' },
  { id: 'macbinary-lwfn', label: 'PostScript font (MacBinary LWFN)', mime: 'application/x-macbinary-font', structuralKind: 'font', offset: 65, hex: '4C57464E', extensions: ['lwfn', 'bin'], specificity: 0.82, formatFamily: 'mac-font', description: 'MacBinary-wrapped PostScript Type 1 outline font: Finder file-type code "LWFN" at MacBinary header offset 65.' },

  // =========================================================================
  // SCIENTIFIC & ENGINEERING — NumPy .npy format spec · NCBI GenBank flat-file
  // format · Maddison et al. NEXUS · Pearson/Lipman FASTA · Cock et al. 2010
  // (FASTQ) · Matrix Science MGF spec · Kemp et al. EDF/EDF+ spec · Clustal
  // format · Kitware VTK file formats guide · ZIB AmiraMesh docs · NAMIC NRRD
  // spec · wwPDB PDB format v3.3 · IUCr CIF 1.1 · hts-specs SAMv1/BAM/BCF2/
  // CRAM v3. NetCDF/HDF/FITS/DICOM/GRIB/BUFR are base-pack entries.
  // =========================================================================
  { id: 'numpy-array', label: 'NumPy array', mime: 'application/x-numpy', structuralKind: 'binary', offset: 0, hex: '934E554D5059', extensions: ['npy'], specificity: 0.96, formatFamily: 'numpy', description: 'NumPy .npy persistent array: 0x93 magic + "NUMPY" + version bytes + a literal-Python header dict (shape/dtype/fortran_order).' },
  { id: 'genbank-locus', label: 'GenBank record', mime: 'text/x-genbank', structuralKind: 'text', offset: 0, hex: '4C4F4355532020', extensions: ['gb', 'genbank', 'gbk'], specificity: 0.9, formatFamily: 'genbank', description: 'NCBI GenBank flat file: the fixed-width "LOCUS" keyword padded with spaces opens every record; 80-column layout per the GenBank release notes.' },
  { id: 'nexus-file', label: 'NEXUS file', mime: 'text/x-nexus', structuralKind: 'text', offset: 0, hex: '234E45585553', extensions: ['nex', 'nexus', 'nxs'], specificity: 0.92, formatFamily: 'nexus', description: 'NEXUS comparative-biology file format (Maddison, Swofford, Maddison 1997): the "#NEXUS" banner opens the file, followed by BEGIN blocks.' },
  { id: 'fasta-header', label: 'FASTA sequence', mime: 'text/x-fasta', structuralKind: 'text', offset: 0, hex: '3E', extensions: ['fasta', 'fa', 'fna', 'faa', 'ffn', 'frn', 'mpfa'], specificity: 0.2, formatFamily: 'fasta', description: 'FASTA ">" description line hint (Pearson & Lipman 1988). Deliberately weak — any quoted mail reply also starts with ">" — the .fasta-family extension is what seals identity, house hint-magic style.' },
  { id: 'fastq-header', label: 'FASTQ sequence', mime: 'text/x-fastq', structuralKind: 'text', offset: 0, hex: '40', extensions: ['fastq', 'fq'], specificity: 0.15, formatFamily: 'fastq', description: 'FASTQ "@" record hint (Cock et al., The Sanger FASTQ file format 2010). Weak alone; extension-corroborated only, like the FASTA hint above.' },
  { id: 'mgf-mass-spec', label: 'Mascot Generic Format', mime: 'text/x-mgf', structuralKind: 'text', offset: 0, hex: '424547494E20494F4E53', extensions: ['mgf'], specificity: 0.42, formatFamily: 'mgf', description: 'Mascot Generic Format mass-spectrometry peak list: "BEGIN IONS" opens each spectrum block. Files carrying leading comment/CHARGE/CHARGE-state headers do not match this probe and rely on the .mgf extension.' },
  { id: 'edf-biosignal', label: 'European Data Format trace', mime: 'application/x-edf', structuralKind: 'binary', offset: 0, hex: '3020202020202020', extensions: ['edf', 'rec'], specificity: 0.45, formatFamily: 'edf', description: 'EDF/EDF+ polygraphic biosignal file: the 8-byte fixed-width version field is the ASCII digit "0" right-padded with spaces per the 1992 EDF specification, followed by patient/recording headers and 16-bit signal records.' },
  { id: 'clustal-alignment', label: 'Clustal alignment', mime: 'text/x-clustal', structuralKind: 'text', offset: 0, hex: '434C555354414C', extensions: ['aln', 'clw', 'clustal'], specificity: 0.9, formatFamily: 'clustal', description: 'ClustalW/ClustalX multiple-sequence alignment header ("CLUSTAL W (… multiple sequence alignment)") with conservation stars in later blocks.' },
  { id: 'vtk-xml', label: 'VTK XML dataset', mime: 'model/vnd.vtk', structuralKind: 'text', offset: 0, hex: '3C56544B46696C65', extensions: ['vti', 'vtp', 'vtu', 'vtr', 'vts', 'vtm', 'vtk'], specificity: 0.92, formatFamily: 'vtk', description: 'Visualization Toolkit XML dataset family (ImageData/StructuredGrid/PolyData/UnstructuredGrid/MultiBlock) in either inline-ASCII or base64-appended encoding.' },
  { id: 'amiramesh', label: 'Amira 3D mesh', mime: 'application/x-amiramesh', structuralKind: 'text', offset: 0, hex: '2320416D6972614D657368', extensions: ['am', 'amira'], specificity: 0.93, formatFamily: 'amira', description: 'ZIB AmiraMesh ASCII header: parameter definitions then a n vertex/lines/triangles sections block; binary payload follows an "# AmiraMesh BINARY" declaration.' },
  { id: 'nrrd-image', label: 'NRRD image', mime: 'application/x-nrrd', structuralKind: 'text', offset: 0, hex: '4E525244', extensions: ['nrrd', 'nhdr'], specificity: 0.75, formatFamily: 'nrrd', description: 'Nearly Raw Raster Data (Kindlmann): "NRRD" + 4-digit spec version opens the self-describing header; detached headers (.nhdr) point at a raw data file.' },
  { id: 'pdb-header-record', label: 'PDB structure', mime: 'text/x-pdb', structuralKind: 'text', offset: 0, hex: '484541444552', extensions: ['pdb', 'ent', 'brk'], specificity: 0.4, formatFamily: 'pdb', description: 'Protein Data Bank HEADER record (wwPDB format v3.3) opening a structure entry at column 1; classification/date occupy the remainder of the 80-column record.' },
  { id: 'pdb-remark-record', label: 'PDB structure', mime: 'text/x-pdb', structuralKind: 'text', offset: 0, hex: '52454D41524B20', extensions: ['pdb', 'ent'], specificity: 0.35, formatFamily: 'pdb', description: 'PDB REMARK record in first position — entries whose HEADER was stripped by processing pipelines still open with REMARK 1/2 reference blocks.' },
  { id: 'cif-data-block', label: 'Crystallographic information file', mime: 'chemical/x-cif', structuralKind: 'text', offset: 0, hex: '646174615F', extensions: ['cif', 'mmcif'], specificity: 0.35, formatFamily: 'cif', description: 'IUCr CIF/mmCIF: every file opens with a "data_<blockname>" token. Weak alone (any lowercase data_ text matches), extension-corroborated.' },
  { id: 'sam-alignment', label: 'SAM sequence alignment', mime: 'text/x-sam', structuralKind: 'text', offset: 0, hex: '40484409564E3A', extensions: ['sam'], specificity: 0.85, formatFamily: 'hts', description: 'SAM v1 (hts-specs): the mandatory "@HD\tVN:" header line opening the alignment file (tab-separated per spec).' },
  { id: 'bam-alignment', label: 'BAM alignment', mime: 'application/x-bam', structuralKind: 'binary', offset: 0, hex: '42414D01', extensions: ['bam'], specificity: 0.96, formatFamily: 'hts', description: 'Binary Alignment Map (hts-specs BAM v1): "BAM\\1" magic followed by the l_text header blob and BGZF-compressed alignment blocks.' },
  { id: 'bcf2-variant', label: 'BCF2 variant calls', mime: 'application/x-bcf', structuralKind: 'binary', offset: 0, hex: '42434602', extensions: ['bcf'], specificity: 0.95, formatFamily: 'hts', description: 'Binary Variant Call Format version 2 (hts-specs BCF2): "BCF\\2" magic + BGZF-blocked body.' },
  { id: 'cram-alignment', label: 'CRAM alignment', mime: 'application/x-cram', structuralKind: 'binary', offset: 0, hex: '4352414D33', extensions: ['cram'], specificity: 0.95, formatFamily: 'hts', description: 'CRAM v3 (hts-specs): "CRAM" + major/minor version bytes followed by the container definitions; sequence data is referenced against the 2-bit encoded reference cache.' },

  // =========================================================================
  // CAD & 3D — Khronos COLLADA 1.5 · Pixar USD crate format + USDZ packaging
  // spec · 3MF Consortium core spec (OPC) · ANSI/ASME Y14.26M (IGES) ·
  // Autodesk FBX SDK docs (ASCII flavor) · ISO 10303-21 (STEP, base pack).
  // =========================================================================
  { id: 'collada-root', label: 'COLLADA model', mime: 'model/vnd.collada+xml', structuralKind: 'text', offset: 0, hex: '3C636F6C6C616461', extensions: ['dae'], specificity: 0.85, formatFamily: 'collada', description: 'COLLADA digital asset document with a bare <collada> root (no XML prolog; the prolog variant resolves through the XML signature + .dae extension).' },
  { id: 'usdc-crate', label: 'USD crate file', mime: 'application/x-usd', structuralKind: 'binary', offset: 0, hex: '5058522D55534443', extensions: ['usdc'], specificity: 0.96, formatFamily: 'usd', description: 'Pixar Universal Scene Description crate binary: "PXR-USDC" + 8-byte bootstrap (version, toc offset, section map) as defined by the USD crate format specification.' },
  { id: 'usdz-package', label: 'USDZ package', mime: 'model/vnd.usdz+zip', structuralKind: 'archive', offset: 30, hex: '64656661756C742E75736463', extensions: ['usdz'], specificity: 0.9, formatFamily: 'usd', description: 'AR-ready USDZ package: an uncompressed ZIP whose first stored entry is the root crate layer "default.usdc" (Pixar USDZ packaging convention; probe mirrors the base EPUB offset-30 mimetype pattern).' },
  { id: 'three-mf', label: '3MF model package', mime: 'model/3mf', structuralKind: 'archive', offset: 30, hex: '33442F33646D6F64656C2E6D6F64656C', extensions: ['3mf'], specificity: 0.9, formatFamily: '3mf', description: '3D Manufacturing Format package (OPC/ZIP): the required 3D model part "3D/3dmodel.model" first when the writer follows the epub-style stored-first convention; the is3mf helper scans the local headers for the general case.' },
  { id: 'iges-start', label: 'IGES drawing', mime: 'model/iges', structuralKind: 'text', offset: 72, hex: '5330303030303031', extensions: ['igs', 'iges'], specificity: 0.72, formatFamily: 'iges', description: 'IGES Initial Graphics Exchange Specification (ANSI/ASME Y14.26M): fixed 80-column records with the section letter in column 73; the first Start-section line ends in "S0000001".' },
  { id: 'fbx-ascii', label: 'FBX model (ascii)', mime: 'application/x-fbx', structuralKind: 'text', offset: 0, hex: '3B20464258', extensions: ['fbx'], specificity: 0.7, formatFamily: 'fbx', description: 'Autodesk FBX ASCII flavor: opens with "; FBX 7.x.x project file" comment banner (the binary Kaydara flavor is a base-pack signature).' },

  // =========================================================================
  // GIS & MAPPING — RFC 7946 (GeoJSON) · OGC KML 2.3 / GML · OpenStreetMap
  // XML v0.6 · MapInfo TAB/MIF interchange docs · ERDAS Imagine HFA · ASPRS
  // LAS 1.4 · ESRI E00/MIF interchange · OGC GeoTIFF 1.1 is TIFF-based (base
  // TIFF magic + GeoKeys — no separate signature exists).
  // =========================================================================
  { id: 'geojson-featurecollection', label: 'GeoJSON FeatureCollection', mime: 'application/geo+json', structuralKind: 'text', offset: 0, hex: '7B2274797065223A2246656174757265436F6C6C656374696F6E22', extensions: ['geojson', 'json'], specificity: 0.7, formatFamily: 'geojson', description: 'RFC 7946 GeoJSON with "type":"FeatureCollection" serialized first — the field order used by every reference implementation (GDAL, geojson.io, shapely dumps).' },
  { id: 'geojson-feature', label: 'GeoJSON Feature', mime: 'application/geo+json', structuralKind: 'text', offset: 0, hex: '7B2274797065223A224665617475726522', extensions: ['geojson', 'json'], specificity: 0.6, formatFamily: 'geojson', description: 'RFC 7946 single-Feature GeoJSON document with "type":"Feature" leading the object.' },
  { id: 'gml-root', label: 'Geography Markup Language', mime: 'application/gml+xml', structuralKind: 'text', offset: 0, hex: '3C676D6C3A', extensions: ['gml', 'xml'], specificity: 0.6, formatFamily: 'gml', description: 'OGC GML feature document with a bare <gml: root (namespaced GML without an XML prolog).' },
  { id: 'osm-root', label: 'OpenStreetMap XML', mime: 'application/vnd.openstreetmap.data+xml', structuralKind: 'text', offset: 0, hex: '3C6F736D', extensions: ['osm', 'xml'], specificity: 0.65, formatFamily: 'osm', description: 'OSM XML v0.6 extract with a bare <osm> root carrying version/generator attributes, then nodes/ways/relations.' },
  { id: 'mapinfo-tab', label: 'MapInfo table', mime: 'application/x-mapinfo-tab', structuralKind: 'text', offset: 0, hex: '217461626C65', extensions: ['tab'], specificity: 0.75, formatFamily: 'mapinfo', description: 'MapInfo Professional TAB header opening with "!table" (the "!version" alternate first line resolves through the .tab extension only).' },
  { id: 'erdas-hfa', label: 'ERDAS Imagine image', mime: 'application/x-erdas-hfa', structuralKind: 'binary', offset: 0, hex: '454846415F4845414445525F544147', extensions: ['img'], specificity: 0.95, formatFamily: 'erdas', description: 'ERDAS Hierarchical File Architecture (Imagine .img): the root Ehfa_Header_Tag node followed by a tagged tree of image layers.' },
  { id: 'kmz-archive', label: 'KML archive', mime: 'application/vnd.google-earth.kmz', structuralKind: 'archive', offset: 30, hex: '646F632E6B6D6C', extensions: ['kmz'], specificity: 0.85, formatFamily: 'kml', description: 'OGC KML zipped distribution: the root doc.kml stored first (offset-30 stored-entry convention; mirrors EPUB/KMZ handling in the base registry).' },
  { id: 'las-pointcloud', label: 'LAS point cloud', mime: 'application/x-las', structuralKind: 'binary', offset: 0, hex: '4C415346', extensions: ['las', 'laz'], specificity: 0.95, formatFamily: 'las', description: 'ASPRS LAS 1.0-1.4 lidar exchange format: "LASF" file signature + global encoding, point-data-record format and count fields (.laz is the LASzip-wrapped sibling).' },
  { id: 'e00-export-uncompressed', label: 'ArcInfo E00 export', mime: 'application/x-e00', structuralKind: 'text', offset: 0, hex: '455850202030', extensions: ['e00'], specificity: 0.6, formatFamily: 'e00', description: 'ESRI ArcInfo interchange file, uncompressed: the fixed "EXP  0" banner (EXP + two spaces + flag) per the E00 interchange documentation.' },
  { id: 'e00-export-compressed', label: 'ArcInfo E00 export (compressed)', mime: 'application/x-e00', structuralKind: 'text', offset: 0, hex: '455850202031', extensions: ['e00'], specificity: 0.6, formatFamily: 'e00', description: 'ESRI ArcInfo interchange file, partially/fully compressed variant: "EXP  1" banner.' },
  { id: 'mif-mapinfo', label: 'MapInfo MIF interchange', mime: 'application/x-mapinfo-mif', structuralKind: 'text', offset: 0, hex: '56657273696F6E20', extensions: ['mif'], specificity: 0.3, formatFamily: 'mapinfo', description: 'MapInfo MIF header hint: the first line "Version 300/450/650" followed by a Charset line. Weak alone ("Version " opens many files); extension-corroborated, house hint-magic style.' },

  // =========================================================================
  // DATABASE & DATA — Oracle Berkeley DB access-method magics (db_page.h) ·
  // PEP 307 pickle protocols 2-5 · R serialization format (RDX3/X headers) ·
  // Microsoft MSF/PDB stream layout · bsonspec.org · safetensors file spec.
  // SQLite (all journal/WAL forms), LevelDB, LMDB, Parquet, ORC, Avro, Arrow
  // and DBF are base-pack entries; the Parquet footer + BSON/safetensors
  // content checks live in the helper section below.
  // =========================================================================
  { id: 'bdb-queue-le', label: 'Berkeley DB (queue, LE)', mime: 'application/x-berkeley-db', structuralKind: 'binary', offset: 12, hex: '53220400', extensions: ['db', 'dat'], specificity: 0.85, formatFamily: 'berkeley', description: 'Berkeley DB queue access method, little-endian metadata page: QAM magic 0x042253 at the page magic field (offset 12).' },
  { id: 'bdb-queue-be', label: 'Berkeley DB (queue, BE)', mime: 'application/x-berkeley-db', structuralKind: 'binary', offset: 12, hex: '00042253', extensions: ['db', 'dat'], specificity: 0.85, formatFamily: 'berkeley', description: 'Berkeley DB queue access method, big-endian metadata page.' },
  { id: 'bdb-recno-le', label: 'Berkeley DB (recno, LE)', mime: 'application/x-berkeley-db', structuralKind: 'binary', offset: 12, hex: '62150600', extensions: ['db', 'dat'], specificity: 0.85, formatFamily: 'berkeley', description: 'Berkeley DB record-number access method magic 0x061562, little-endian (complements the base hash/btree LE entries).' },
  { id: 'bdb-recno-be', label: 'Berkeley DB (recno, BE)', mime: 'application/x-berkeley-db', structuralKind: 'binary', offset: 12, hex: '00061562', extensions: ['db', 'dat'], specificity: 0.85, formatFamily: 'berkeley', description: 'Berkeley DB record-number access method, big-endian metadata page.' },
  { id: 'bdb-hash-be', label: 'Berkeley DB (hash, BE)', mime: 'application/x-berkeley-db', structuralKind: 'binary', offset: 12, hex: '00061561', extensions: ['db', 'dat'], specificity: 0.85, formatFamily: 'berkeley', description: 'Berkeley DB hash access method magic 0x061561, big-endian metadata page.' },
  { id: 'bdb-btree-be', label: 'Berkeley DB (btree, BE)', mime: 'application/x-berkeley-db', structuralKind: 'binary', offset: 12, hex: '00053162', extensions: ['db', 'dat'], specificity: 0.85, formatFamily: 'berkeley', description: 'Berkeley DB btree access method magic 0x053162, big-endian metadata page.' },
  { id: 'bdb-log-le', label: 'Berkeley DB log (LE)', mime: 'application/x-berkeley-db-log', structuralKind: 'binary', offset: 0, hex: '88090400', extensions: ['db-log'], specificity: 0.8, formatFamily: 'berkeley', description: 'Berkeley DB transaction-log file: LOGMAGIC 0x040988 + version at record zero, little-endian.' },
  { id: 'bdb-log-be', label: 'Berkeley DB log (BE)', mime: 'application/x-berkeley-db-log', structuralKind: 'binary', offset: 0, hex: '00040988', extensions: ['db-log'], specificity: 0.8, formatFamily: 'berkeley', description: 'Berkeley DB transaction-log file, big-endian magic word.' },
  { id: 'pickle-protocol2', label: 'Python pickle (protocol 2)', mime: 'application/x-pickle', structuralKind: 'binary', offset: 0, hex: '8002', extensions: ['pkl', 'pickle'], specificity: 0.45, formatFamily: 'python', description: 'Python pickle stream, protocol 2 (PEP 307): 0x80 + protocol byte opens binary-mode pickles. Code-execution hazard when unpickled — the risk scanner flags .pkl content.' },
  { id: 'pickle-protocol3', label: 'Python pickle (protocol 3)', mime: 'application/x-pickle', structuralKind: 'binary', offset: 0, hex: '8003', extensions: ['pkl', 'pickle'], specificity: 0.45, formatFamily: 'python', description: 'Python pickle stream, protocol 3 (Python 3.x default before 3.8): 0x80 03 prologue.' },
  { id: 'pickle-protocol4', label: 'Python pickle (protocol 4)', mime: 'application/x-pickle', structuralKind: 'binary', offset: 0, hex: '8004', extensions: ['pkl', 'pickle'], specificity: 0.45, formatFamily: 'python', description: 'Python pickle stream, protocol 4 (PEP 3154, Python 3.8 default): 0x80 04 prologue with framing opcodes.' },
  { id: 'pickle-protocol5', label: 'Python pickle (protocol 5)', mime: 'application/x-pickle', structuralKind: 'binary', offset: 0, hex: '8005', extensions: ['pkl', 'pickle'], specificity: 0.45, formatFamily: 'python', description: 'Python pickle stream, protocol 5 (PEP 574, out-of-band buffers): 0x80 05 prologue.' },
  { id: 'r-rdata', label: 'R workspace', mime: 'application/x-r-data', structuralKind: 'binary', offset: 0, hex: '524458330A', extensions: ['rdata', 'rda'], specificity: 0.85, formatFamily: 'r', description: 'R serialized workspace: "RDX3\\n" + serialization version marker ("X\\n") followed by the object table; RDX2 opens legacy workspaces (not probed — too weak).' },
  { id: 'r-rds', label: 'R single object', mime: 'application/x-rds', structuralKind: 'binary', offset: 0, hex: '580A', extensions: ['rds'], specificity: 0.2, formatFamily: 'r', description: 'RDS single-object serialization: bare "X\\n" version marker. Two-byte hint — extension-corroborated only (house hint-magic style).' },
  { id: 'ms-pdb-msf7', label: 'MS program database (MSF 7)', mime: 'application/x-ms-pdb', structuralKind: 'binary', offset: 0, hex: '4D6963726F736F667420432F432B204D534620372E3030', extensions: ['pdb'], specificity: 0.97, formatFamily: 'ms-pdb', description: 'Visual C++ program database, multi-stream format 7.00 stream-zero banner (MSF 2.00 from VC6 is legacy; "pdb" also maps Protein Data Bank text — magic arbitrates).' },

  // =========================================================================
  // DISK & SYSTEM — POSIX.2 cpio (070702 CRC variant) · lzop file format ·
  // AOSP sparse_format.h / bootimg.h · Linux MTD JFFS2 design doc · RFC 8878
  // §3.1.1.4 (zstd skippable frames 0x184D2A5x) · RFC 1740 AppleSingle/
  // AppleDouble · BinHex 4.0 spec · uuencode(1)/yEnc 1.3 · Symantec Ghost.
  // =========================================================================
  { id: 'cpio-newc-crc', label: 'cpio archive (newc, CRC)', mime: 'application/x-cpio', structuralKind: 'archive', offset: 0, hex: '303730373032', extensions: ['cpio'], specificity: 0.9, formatFamily: 'cpio', description: 'SVR4 cpio "newc" ASCII header with CRC checksums (070702); complements the base 070701/070707/binary entries.' },
  { id: 'lzop-archive', label: 'lzop compressed file', mime: 'application/x-lzop', structuralKind: 'archive', offset: 0, hex: '894C5A4F000D0A1A0A', extensions: ['lzo'], specificity: 0.97, formatFamily: 'lzop', description: 'lzop container frame: 0x89 "LZO" + checksum-delimited 00 0D 0A 1A 0A trailer (the raw LZO1X streams themselves carry no magic).' },
  { id: 'android-sparse', label: 'Android sparse image', mime: 'application/x-android-sparse', structuralKind: 'binary', offset: 0, hex: '3AFF26ED', extensions: ['img', 'simg'], specificity: 0.95, formatFamily: 'android-image', description: 'AOSP sparse image (simg): SPARSE_HEADER_MAGIC 0xED26FF3A little-endian, followed by chunk records; simg2img expands it onto raw ext4.' },
  { id: 'android-boot', label: 'Android boot image', mime: 'application/x-android-boot', structuralKind: 'binary', offset: 0, hex: '414E44524F494421', extensions: ['img', 'boot'], specificity: 0.97, formatFamily: 'android-image', description: 'AOSP boot image: BOOT_MAGIC "ANDROID!" + kernel/ramdisk/second-stage page counts (bootimg.h).' },
  { id: 'jffs2-le', label: 'JFFS2 filesystem', mime: 'application/x-jffs2', structuralKind: 'binary', offset: 0, hex: '8519', extensions: ['jffs2', 'img'], specificity: 0.5, formatFamily: 'filesystem', description: 'Journalling Flash File System v2, little-endian node magic 0x1985 (Linux MTD); big-endian builds store 1985 byte-swapped.' },
  { id: 'jffs2-be', label: 'JFFS2 filesystem (BE)', mime: 'application/x-jffs2', structuralKind: 'binary', offset: 0, hex: '1985', extensions: ['jffs2', 'img'], specificity: 0.5, formatFamily: 'filesystem', description: 'JFFS2 big-endian node magic 0x1985 in network order.' },
  { id: 'zstd-skippable', label: 'Zstandard skippable frame', mime: 'application/zstd', structuralKind: 'archive', offset: 0, hex: '502A4D18', maskHex: 'F0FFFFFF', extensions: ['zst', 'zstd'], specificity: 0.9, formatFamily: 'zstd', description: 'RFC 8878 skippable frame: magic numbers 0x184D2A50 through 0x184D2A5F (masked low nibble) wrap user metadata a conforming decoder must ignore.' },
  { id: 'applesingle', label: 'AppleSingle file', mime: 'application/applefile', structuralKind: 'binary', offset: 0, hex: '00051600', extensions: ['as', 'bin'], specificity: 0.9, formatFamily: 'applesingle', description: 'RFC 1740 AppleSingle: magic 0x00051600 + version + entry descriptor table bundling a Mac file fork set into one stream.' },
  { id: 'appledouble', label: 'AppleDouble file', mime: 'multipart/appledouble', structuralKind: 'binary', offset: 0, hex: '00051607', extensions: ['adf', 'bin'], specificity: 0.9, formatFamily: 'applesingle', description: 'RFC 1740 AppleDouble: magic 0x00051607 — the resource-fork-only companion stream used for macOS metadata on foreign filesystems.' },
  { id: 'binhex4', label: 'BinHex 4.0 file', mime: 'application/mac-binhex40', structuralKind: 'text', offset: 0, hex: '28546869732066696C65206D75737420626520636F6E76657274656420776974682042696E486578', extensions: ['hqx'], specificity: 0.97, formatFamily: 'binhex', description: 'BinHex 4.0 self-describing banner: "(This file must be converted with BinHex 4.0)" followed by the 7-bit ASCII RLE/hex fork encoding.' },
  { id: 'uuencode-body', label: 'uuencoded file', mime: 'application/x-uuencode', structuralKind: 'text', offset: 0, hex: '626567696E20', extensions: ['uue', 'uu'], specificity: 0.5, formatFamily: 'uuencode', description: 'uuencode(1) transfer file: "begin <mode> <name>" header line before the ASCII85-style payload. Medium specificity — "begin " alone is also English prose.' },
  { id: 'yenc-body', label: 'yEnc file', mime: 'application/x-yenc', structuralKind: 'text', offset: 0, hex: '3D79626567696E', extensions: ['yenc', 'ync', 'ncy'], specificity: 0.9, formatFamily: 'yenc', description: 'yEnc 1.3 binary transfer framing: "=ybegin" part header with line/size parameters, followed by 8-bit-safe escaped payload.' },
  { id: 'ghost-image', label: 'Norton Ghost image', mime: 'application/x-ghost-image', specificity: 0.4, structuralKind: 'binary', offset: 0, hex: 'FEEF', extensions: ['gho', 'ghs'], formatFamily: 'ghost', description: 'Symantec/Norton Ghost image FE EF header (Kessler\'s file-signature table). Two-byte magic — extension-corroborated, best effort.' },

  // =========================================================================
  // FIRMWARE & EMBEDDED — Microsoft UF2 spec · STMicroelectronics DfuSe ·
  // Pan Docs (Game Boy logo) / GBATEK (GBA logo) · Sega Mega Drive software
  // standard · WiiBrew WAD/GCN/Wii headers · Nintendo FDS/SMS formats ·
  // Sony PS-X EXE · Espressif esp_image format · devicetree specification
  // (FDT magic 0xD00DFEED) · PE/COFF machine words · classic a.out magic
  // numbers. ELF/iNES/N64/3DS/Doom/WAD-emulation live in the base packs.
  // =========================================================================
  { id: 'uf2-firmware', label: 'UF2 firmware image', mime: 'application/x-uf2', structuralKind: 'binary', offset: 0, hex: '5546320A', extensions: ['uf2'], specificity: 0.96, formatFamily: 'uf2', description: 'Microsoft USB Flashing Format: "UF2\\n" magic 0x0A324655 + 512-byte blocks with 32-byte payloads designed for FAT-copyable flashing.' },
  { id: 'dfuse-firmware', label: 'DfuSe firmware image', mime: 'application/x-dfu', structuralKind: 'binary', offset: 0, hex: '4466755365', extensions: ['dfu'], specificity: 0.95, formatFamily: 'dfuse', description: 'STMicroelectronics DfuSe file: "DfuSe" + version + image prefixes wrapped around the target memory zones enumerated for DFU upload.' },
  { id: 'gameboy-cartridge', label: 'Game Boy cartridge', mime: 'application/x-gameboy-rom', structuralKind: 'binary', offset: 260, hex: 'CEED6666CC0D000B03730083000C000D0008111F8889000EDCCC6EE6DDDDD999', extensions: ['gb'], specificity: 0.97, formatFamily: 'emulation', description: 'Game Boy cartridge header at 0x104: the first 32 bytes of the 48-byte Nintendo logo bitmap (CE ED 66 66 CC 0D …) that the SM83 boot ROM verifies byte-for-byte (Pan Docs).' },
  { id: 'gba-cartridge', label: 'Game Boy Advance cartridge', mime: 'application/x-gba-rom', structuralKind: 'binary', offset: 4, hex: '24FFAE51699AA2213D84820A84E409AD', extensions: ['gba', 'agb'], specificity: 0.97, formatFamily: 'emulation', description: 'GBA cartridge header at 0x04: the 156-byte Nintendo logo\'s first 16 bytes (24 FF AE 51 69 9A A2 21 3D 84 82 0A 84 E4 09 AD) checked by the BIOS (GBATEK).' },
  { id: 'genesis-cartridge', label: 'Sega Mega Drive cartridge', mime: 'application/x-genesis-rom', structuralKind: 'binary', offset: 256, hex: '53454741', extensions: ['md', 'gen', 'smd', 'bin'], specificity: 0.93, formatFamily: 'emulation', description: 'Mega Drive/Genesis ROM standard header: the "SEGA" console-name field at 0x100, followed by copyright/serial/domestic fields to 0x200.' },
  { id: 'sms-cartridge', label: 'Master System cartridge', mime: 'application/x-sms-rom', structuralKind: 'binary', offset: 32752, hex: '544D522053454741', extensions: ['sms', 'gg'], specificity: 0.93, formatFamily: 'emulation', description: 'Sega Master System/Game Gear ROM standard: "TMR SEGA" checksum signature at 0x7FF0 in 32 KB images (0x3FF0 in 16 KB — see the sibling entry).' },
  { id: 'sms-cartridge-16k', label: 'Master System cartridge (16K)', mime: 'application/x-sms-rom', structuralKind: 'binary', offset: 16368, hex: '544D522053454741', extensions: ['sms', 'gg'], specificity: 0.93, formatFamily: 'emulation', description: 'Sega Master System "TMR SEGA" signature at 0x3FF0 for 16 KB images (the header floats to the end of the mapped ROM area).' },
  { id: 'fds-disk', label: 'Famicom Disk image', mime: 'application/x-fds-image', structuralKind: 'binary', offset: 0, hex: '4644531A', extensions: ['fds'], specificity: 0.93, formatFamily: 'emulation', description: 'Famicom Disk System card dump: "FDS\\x1A" + disk-number block headers as read from the RAM adapter.' },
  { id: 'wii-wad', label: 'Wii WAD package', mime: 'application/x-wii-wad', structuralKind: 'binary', offset: 4, hex: '49735744', extensions: ['wad'], specificity: 0.95, formatFamily: 'emulation', description: 'Wii WAD installer package: 32-byte header whose size word (0x00000020) precedes the "IsWD" type tag, then certificate/tmd/content sections.' },
  { id: 'gcn-disc', label: 'GameCube disc image', mime: 'application/x-gcn-iso', structuralKind: 'binary', offset: 28, hex: 'C2339F3D', extensions: ['iso', 'gcm'], specificity: 0.95, formatFamily: 'emulation', description: 'GameCube disc header: the 0xC2339F3D disc-id magic at 0x1C (after the console/book-type and game-code fields).' },
  { id: 'wii-disc', label: 'Wii disc image', mime: 'application/x-wii-iso', structuralKind: 'binary', offset: 24, hex: '5D1C9EA3', extensions: ['iso', 'wii'], specificity: 0.95, formatFamily: 'emulation', description: 'Wii disc header: the 0x5D1C9EA3 magic at 0x18 identifying Wii (RVL) disc images; GameCube images keep the GCN magic above.' },
  { id: 'psx-exe', label: 'PlayStation executable', mime: 'application/x-psx-exe', structuralKind: 'executable', offset: 0, hex: '50532D5820455845', extensions: ['exe', 'psx'], specificity: 0.95, formatFamily: 'psx', description: 'Sony PS-X EXE header ("PS-X EXE") opening Psy-Q-linked PlayStation executables, followed by the text/data load addresses and stack pointer.' },
  { id: 'esp-image', label: 'ESP firmware image', mime: 'application/x-espressif-image', structuralKind: 'binary', offset: 0, hex: 'E9', extensions: ['bin'], specificity: 0.3, formatFamily: 'esp', description: 'Espressif esp_image header: magic byte 0xE9 + segment count/entry-point fields. One-byte hint — extension-corroborated (flash dumps at 0x1000).' },
  { id: 'fdt-blob', label: 'Device tree blob', mime: 'application/x-device-tree-blob', structuralKind: 'binary', offset: 0, hex: 'D00DFEED', extensions: ['dtb', 'dtbo'], specificity: 0.9, formatFamily: 'fdt', description: 'Flattened Device Tree (devicetree specification): magic 0xD00DFEED + totalsize/struct-block offsets. FIT images (u-boot) wrap the same magic and keep their higher-specificity base entry.' },
  { id: 'coff-i386', label: 'COFF object (i386)', mime: 'application/x-coff', structuralKind: 'executable', offset: 0, hex: '4C01', extensions: ['obj', 'o'], specificity: 0.25, formatFamily: 'coff', description: 'COFF relocatable object: machine word 0x014C (Intel 386) little-endian opens the file header. Two-byte hint — extension-corroborated (PE/COFF spec §2).' },
  { id: 'coff-x64', label: 'COFF object (x86-64)', mime: 'application/x-coff', structuralKind: 'executable', offset: 0, hex: '6486', extensions: ['obj', 'o'], specificity: 0.25, formatFamily: 'coff', description: 'COFF relocatable object: machine word 0x8664 (AMD64) little-endian (PE/COFF spec §2).' },
  { id: 'aout-zmagic', label: 'a.out executable (ZMAGIC)', mime: 'application/x-aout', structuralKind: 'executable', offset: 0, hex: '0B01', specificity: 0.2, extensions: ['aout', 'o'], formatFamily: 'aout', description: 'Classic a.out ZMAGIC (demand-paged) magic 0x10B little-endian in the a_info word (i386/BSD toolchains).' },
  { id: 'aout-qmagic', label: 'a.out executable (QMAGIC)', mime: 'application/x-aout', structuralKind: 'executable', offset: 0, hex: 'CC00', specificity: 0.2, extensions: ['aout', 'o'], formatFamily: 'aout', description: 'Linux QMAGIC a.out magic 0xCC — page-mapped-at-0x1000 executable layout from pre-ELF Linux binaries.' },
  { id: 'intel-hex-16', label: 'Intel HEX stream', mime: 'text/x-intel-hex', structuralKind: 'text', offset: 0, hex: '3A3130', extensions: ['hex', 'ihex'], specificity: 0.4, formatFamily: 'firmware-text', description: 'Intel HEX record stream opening with the dominant 16-byte data record ":10" (record length 0x10) — a stronger sibling of the base ":" hint for Arduino/AVR dumps.' },

  // =========================================================================
  // EBOOKS & DOCS — MS WinHelp 3.1/4 format (magic 0x00035F3F) · Adobe DSC
  // (EPS binary preview header) · Sony PSP PBP format · LyX document format ·
  // ISO/IEC 14772 (VRML 2.0 header) · W3C RDF 1.1 Turtle · Blorb 2.0 ·
  // Glulx 3.1 spec · Donald Knuth's DVI format (pre opcode 247 + id byte).
  // =========================================================================
  { id: 'winhelp', label: 'Windows help file', mime: 'application/winhlp', structuralKind: 'document', offset: 0, hex: '3F5F0300', extensions: ['hlp'], specificity: 0.95, formatFamily: 'winhelp', description: 'WinHelp 3.1/4 database: magic 0x00035F3F little-endian + version + file-size fields; topic/BTREE pages follow.' },
  { id: 'eps-binary-header', label: 'EPS with binary preview', mime: 'application/postscript', structuralKind: 'document', offset: 0, hex: 'C5D0D3C6', extensions: ['eps', 'epsf'], specificity: 0.95, formatFamily: 'postscript', description: 'Encapsulated PostScript carrying a DOS/Windows binary preview: the C5 D0 D3 C6 sentinel precedes the offsets to the PostScript, WMF and TIFF sections (Adobe DSC).' },
  { id: 'psp-pbp', label: 'PSP eboot package', mime: 'application/x-psp-eboot', structuralKind: 'binary', offset: 0, hex: '00504250', extensions: ['pbp'], specificity: 0.93, formatFamily: 'psp', description: 'Sony PSP PBP container: "\\0PBP" + version word + the param/icon/data section pointer table used by EBOOT.PBP updates.' },
  { id: 'tex-dvi-id2', label: 'TeX DVI document', mime: 'application/x-dvi', structuralKind: 'document', offset: 0, hex: 'F702', extensions: ['dvi'], specificity: 0.6, formatFamily: 'dvi', description: 'Device-independent TeX output: the pre opcode 247 (0xF7) followed by id byte 2 (0x02), the canonical DVI format identifier.' },
  { id: 'tex-dvi-id3', label: 'TeX DVI document (id 3)', mime: 'application/x-dvi', structuralKind: 'document', offset: 0, hex: 'F703', extensions: ['dvi'], specificity: 0.6, formatFamily: 'dvi', description: 'TeX DVI stream with id byte 3 (format variants emitted by some extended drivers); xdv (XeTeX) carries id 6-7 and is not probed.' },
  { id: 'lyx-document', label: 'LyX document', mime: 'application/x-lyx', structuralKind: 'text', offset: 0, hex: '234C7948', extensions: ['lyx'], specificity: 0.8, formatFamily: 'lyx', description: 'LyX document format: "#LyX 2.x" banner line followed by the \\lyxformat token and the document body.' },
  { id: 'vrml-world', label: 'VRML 2.0 world', mime: 'model/vrml', structuralKind: 'text', offset: 0, hex: '2356524D4C2056322E302075746638', extensions: ['wrl', 'vrml'], specificity: 0.92, formatFamily: 'vrml', description: 'VRML97 world: the mandatory "#VRML V2.0 utf8" header line (ISO/IEC 14772-1); the 1.0 ASCII dialect ("#VRML V1.0 ascii") resolves via the .wrl extension only.' },
  { id: 'rdf-turtle', label: 'RDF Turtle document', mime: 'text/turtle', structuralKind: 'text', offset: 0, hex: '40707265666978', extensions: ['ttl'], specificity: 0.55, formatFamily: 'rdf', description: 'W3C RDF 1.1 Turtle: "@prefix" (or "@base") directive opening the document — also covers Notation3 documents (.n3), which share the directive grammar.' },
  { id: 'blorb-bundle', label: 'Blorb resource bundle', mime: 'application/x-blorb', structuralKind: 'archive', offset: 8, hex: '49465253', extensions: ['blorb', 'blb', 'zblorb', 'gblorb'], specificity: 0.9, formatFamily: 'blorb', description: 'Blorb 2.0 interactive-fiction bundle: IFF FORM container whose form type is "IFRS", wrapping pictures/sounds plus the Z-machine or Glulx story chunk.' },
  { id: 'glulx-story', label: 'Glulx story file', mime: 'application/x-glulx', structuralKind: 'executable', offset: 0, hex: '476C756C', extensions: ['ulx'], specificity: 0.9, formatFamily: 'glulx', description: 'Glulx 3.1 virtual-machine story file: "Glul" magic + version + ROM/RAM layout consumed by the Glulx interpreter.' },

  // =========================================================================
  // CONSOLE ARCHIVES & COMPRESSION (same family tree) — Nintendo RARC/Yaz0/
  // Yay0/U8 container specs (WiiBrew / Kellner480), the compact-ISO (CISO)
  // format shared by PSP/Wii tools, and the TI variable-file banner.
  // =========================================================================
  { id: 'nintendo-rarc', label: 'Nintendo RARC archive', mime: 'application/x-rarc', structuralKind: 'archive', offset: 0, hex: '52415243', extensions: ['rarc', 'arc'], specificity: 0.93, formatFamily: 'nintendo', description: 'Nintendo resource archive (GameCube/Wii): "RARC" magic + node/file-table offsets used by Mario Kart and friends.' },
  { id: 'nintendo-yaz0', label: 'Yaz0 stream', mime: 'application/x-yaz0', structuralKind: 'archive', offset: 0, hex: '59617A30', extensions: ['yaz0', 'szs'], specificity: 0.94, formatFamily: 'nintendo', description: 'Nintendo Yaz0 LZ compression header ("Yaz0" + uncompressed size + window flags) — the .szs distribution wrapper.' },
  { id: 'nintendo-yay0', label: 'Yay0 stream', mime: 'application/x-yay0', structuralKind: 'archive', offset: 0, hex: '59617930', extensions: ['yay0'], specificity: 0.94, formatFamily: 'nintendo', description: 'Yay0 — the older big-endian-link variant of Nintendo\'s Yaz0 compression (identical decode model, different chunk layout).' },
  { id: 'nintendo-u8', label: 'U8 archive', mime: 'application/x-u8', structuralKind: 'archive', offset: 0, hex: '55AA380D', extensions: ['u8', 'arc'], specificity: 0.93, formatFamily: 'nintendo', description: 'Nintendo U-8 tree archive: 0x55AA380D magic + root node offset + string table, the standard Wii filesystem container.' },
  { id: 'compact-iso', label: 'Compact ISO image', mime: 'application/x-ciso', structuralKind: 'archive', offset: 0, hex: '4349534F', extensions: ['ciso', 'cso'], specificity: 0.94, formatFamily: 'disc-image', description: 'CISO compact disc image ("CISO" + block size + map): the PSP CSO and Wii scrubber format.' },
  { id: 'ti-variable', label: 'TI calculator variable', mime: 'application/x-ti-variable', structuralKind: 'binary', offset: 0, hex: '2A2A54493833462A', extensions: ['8xp', '8xk', '8xm', '8xl'], specificity: 0.95, formatFamily: 'ti', description: 'TI-83 Plus family variable group: "**TI83F*" banner followed by the 3-byte comment, data-length word and var entries.' },
];

// ---------------------------------------------------------------------------
// Compilation — offset index mirroring signatures.ts (longest-first buckets)
// ---------------------------------------------------------------------------

interface CompiledDeep {
  readonly sig: MagicSignature;
  readonly bytes: Uint8Array;
  readonly mask: Uint8Array | null;
}

const DEEP_INDEX: ReadonlyMap<number, readonly CompiledDeep[]> = (() => {
  const map = new Map<number, CompiledDeep[]>();
  for (const sig of DEEP_SIGNATURES) {
    const bytes = hexToBytes(sig.hex);
    let mask: Uint8Array | null = null;
    if (sig.maskHex) {
      mask = hexToBytes(sig.maskHex);
      if (mask.length !== bytes.length) mask = bytes.slice();
    }
    const entry: CompiledDeep = { sig, bytes, mask };
    const bucket = map.get(sig.offset);
    if (bucket) bucket.push(entry);
    else map.set(sig.offset, [entry]);
  }
  for (const bucket of map.values()) bucket.sort((a, b) => b.bytes.length - a.bytes.length);
  return map;
})();

/** Number of signatures in the deep pack (exported for engine telemetry). */
export const DEEP_SIGNATURE_COUNT = DEEP_SIGNATURES.length;

/** Registry lookup within the deep pack only. */
export function deepSignatureById(id: string): MagicSignature | null {
  for (const sig of DEEP_SIGNATURES) if (sig.id === id) return sig;
  return null;
}

function deepBytesToHex(bytes: Uint8Array, start: number, end: number): string {
  let out = '';
  for (let i = start; i < end; i++) out += bytes[i].toString(16).toUpperCase().padStart(2, '0');
  return out;
}

/**
 * Match the deep signature index against a buffer. Same contract as
 * matchSignatures in signatures.ts: masked byte comparison at fixed offsets,
 * results ordered by specificity desc, then pattern length desc; never
 * throws. Complements the base matcher — call both and merge when wiring the
 * deep pack into the pipeline.
 */
export function matchDeepSignatures(bytes: Uint8Array, limit = 8): SignatureMatch[] {
  const matches: SignatureMatch[] = [];
  for (const [offset, bucket] of DEEP_INDEX) {
    if (offset >= bytes.length) continue;
    for (const cs of bucket) {
      const end = offset + cs.bytes.length;
      if (end > bytes.length) continue;
      let matched = true;
      if (cs.mask) {
        for (let i = 0; i < cs.bytes.length; i++) {
          if ((bytes[offset + i] & cs.mask[i]) !== (cs.bytes[i] & cs.mask[i])) {
            matched = false;
            break;
          }
        }
      } else {
        for (let i = 0; i < cs.bytes.length; i++) {
          if (bytes[offset + i] !== cs.bytes[i]) {
            matched = false;
            break;
          }
        }
      }
      if (!matched) continue;
      matches.push({
        signatureId: cs.sig.id,
        label: cs.sig.label,
        offset,
        matchedHex: deepBytesToHex(bytes, offset, end),
        specificity: cs.sig.specificity,
      });
      if (matches.length >= 32) break;
    }
    if (matches.length >= 32) break;
  }
  matches.sort((a, b) =>
    b.specificity - a.specificity || b.matchedHex.length - a.matchedHex.length || a.offset - b.offset,
  );
  return matches.slice(0, Math.max(1, limit));
}

// ---------------------------------------------------------------------------
// Special detectors — formats a fixed offset cannot express
// ---------------------------------------------------------------------------

/** True when `bytes` looks like an ASCII window (used by text-format scans). */
function asciiWindow(bytes: Uint8Array, start: number, length: number): string {
  const end = Math.min(bytes.length, start + length);
  let out = '';
  for (let i = start; i < end; i++) out += String.fromCharCode(bytes[i]);
  return out;
}

function windowContains(bytes: Uint8Array, needle: string, capBytes: number): boolean {
  const scan = Math.min(bytes.length, capBytes);
  const text = asciiWindow(bytes, 0, scan);
  return text.includes(needle);
}

/**
 * Binary STL structural check (ISO/CD 52915 / the STL fact sheet): an
 * 80-byte vendor header, a u32 triangle count at offset 80, then exactly
 * count * 50 bytes of normal+vertex+attribute records. ASCII STL files
 * open with "solid" and are owned by the base signature.
 */
export function isBinaryStl(bytes: Uint8Array): boolean {
  if (bytes.length < 84) return false;
  // An ASCII STL starts with "solid" and must not be mistaken for binary.
  if (bytes[0] === 0x73 && bytes[1] === 0x6f && bytes[2] === 0x6c && bytes[3] === 0x69 && bytes[4] === 0x64) {
    return false;
  }
  const count = (bytes[80] | (bytes[81] << 8) | (bytes[82] << 16) | (bytes[83] << 24)) >>> 0;
  if (count === 0 || count > 100_000_000) return false;
  const expected = 84 + count * 50;
  if (bytes.length === expected) return true;
  // Some writers append padding/MTL data; tolerate small trailing slack only.
  return bytes.length > expected && bytes.length - expected <= 4096;
}

/**
 * IFC discrimination: IFC models are STEP physical files (ISO 10303-21, base
 * signature) whose FILE_SCHEMA names an IFC platform. Returns the schema
 * token (e.g. 'IFC2X3', 'IFC4') or null when no IFC schema is declared in
 * the first 4 KiB.
 */
export function detectIfcStep(bytes: Uint8Array): string | null {
  const head = asciiWindow(bytes, 0, 4096);
  if (!head.includes('FILE_SCHEMA')) return null;
  const m = /FILE_SCHEMA\s*\(\s*\(\s*'(IFC[^']*)'/.exec(head);
  return m !== null ? m[1] : null;
}

/**
 * MBTiles 1.3 check (Mapbox spec): a SQLite database whose schema carries
 * the `metadata` and `tiles` tables. The fixed application_id brand is not
 * universally written by producers, so the table DDL is scanned instead.
 */
export function isMbtiles(bytes: Uint8Array): boolean {
  const head = asciiWindow(bytes, 0, 8);
  if (head !== 'SQLite f') return false;
  const window = asciiWindow(bytes, 0, Math.min(bytes.length, 65_536));
  const hasMetadata = /CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?["']?metadata["']?/i.test(window);
  const hasTiles = /CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?["']?tiles["']?/i.test(window) ||
    /CREATE\s+VIEW\s+(?:IF\s+NOT\s+EXISTS\s+)?["']?tiles["']?/i.test(window);
  return hasMetadata && hasTiles;
}

/**
 * XPS (ECMA-388 / OPC) check: a ZIP package carrying the required
 * FixedDocumentSequence part. Best effort — the part may be deflated in
 * producer-specific layouts; stored/uncompressed streams expose the name.
 */
export function isXps(bytes: Uint8Array): boolean {
  if (bytes[0] !== 0x50 || bytes[1] !== 0x4b) return false;
  return windowContains(bytes, 'FixedDocumentSequence', 262_144);
}

/**
 * 3MF (3MF Consortium, OPC-based) check: a ZIP package carrying the required
 * 3D/3dmodel.model part; complements the offset-30 stored-first signature.
 */
export function is3mf(bytes: Uint8Array): boolean {
  if (bytes[0] !== 0x50 || bytes[1] !== 0x4b) return false;
  return windowContains(bytes, '3D/3dmodel.model', 262_144);
}

/**
 * Apache Parquet footer check: the format spec requires the 4-byte "PAR1"
 * magic at BOTH the head (base signature) and the tail of the file.
 */
export function hasParquetFooter(bytes: Uint8Array): boolean {
  if (bytes.length < 12) return false;
  const n = bytes.length;
  return bytes[n - 4] === 0x50 && bytes[n - 3] === 0x41 && bytes[n - 2] === 0x52 && bytes[n - 1] === 0x31;
}

/**
 * BSON document check (bsonspec.org): a little-endian int32 total length in
 * [5, buffer size], a plausible element type byte (0x01..0x0C, 0x7F, 0xFF)
 * at offset 4, and a 0x00 EOO terminator at length-1.
 */
export function looksLikeBson(bytes: Uint8Array): boolean {
  if (bytes.length < 5) return false;
  const len = (bytes[0] | (bytes[1] << 8) | (bytes[2] << 16) | (bytes[3] << 24)) >>> 0;
  if (len < 5 || len > bytes.length) return false;
  const type = bytes[4];
  const validType = (type >= 0x01 && type <= 0x0c) || type === 0x7f || type === 0xff;
  return validType && bytes[len - 1] === 0x00;
}

/**
 * Safetensors header check (HuggingFace file spec): an 8-byte little-endian
 * header length followed by that many bytes of JSON (opening '{', closing
 * '}') naming the tensor buffer.
 */
export function looksLikeSafetensors(bytes: Uint8Array): boolean {
  if (bytes.length < 10) return false;
  const headerLen =
    bytes[0] | (bytes[1] << 8) | (bytes[2] << 16) | (bytes[3] << 24); // low 32 bits of u64 are plenty for sanity
  if (headerLen < 2 || headerLen > 100_000_000) return false;
  if (8 + headerLen > bytes.length) return false;
  return bytes[8] === 0x7b && bytes[8 + headerLen - 1] === 0x7d;
}

/**
 * Protobuf wire-format heuristic — DOCUMENTED LOW CONFIDENCE. The wire
 * format (protobuf.dev/programming-guides/encoding) has no magic: this walks
 * field records (varint key = field# << 3 | wire type 0..5) for up to 128
 * fields / 256 bytes and accepts only exact-consuming, small-field-number
 * walks. A null return proves nothing; a match is still only a hint and must
 * never outrank a real signature.
 */
export function looksLikeProtobufWire(bytes: Uint8Array): boolean {
  const limit = Math.min(bytes.length, 256);
  let pos = 0;
  let fields = 0;
  while (pos < limit && fields < 128) {
    const keyStart = pos;
    let key = 0;
    let shift = 0;
    // Varint key decode.
    while (pos < limit && shift <= 28) {
      const b = bytes[pos++];
      key |= (b & 0x7f) << shift;
      if ((b & 0x80) === 0) break;
      shift += 7;
    }
    if (pos === limit && (bytes[limit - 1] & 0x80) !== 0) return false; // truncated varint
    if (pos - keyStart > 5) return false; // key varints are at most 5 bytes for sane field numbers
    const fieldNo = key >>> 3;
    const wireType = key & 0x07;
    if (fieldNo < 1 || fieldNo > 1000) return false;
    switch (wireType) {
      case 0: {
        // Varint payload.
        let shift2 = 0;
        while (pos < limit) {
          const b = bytes[pos++];
          if ((b & 0x80) === 0) break;
          shift2 += 7;
          if (shift2 > 63) return false;
        }
        break;
      }
      case 1:
        pos += 8; // 64-bit
        break;
      case 2: {
        // Length-delimited: read a varint length then skip that many bytes.
        let len = 0;
        let shift3 = 0;
        while (pos < limit && shift3 <= 28) {
          const b = bytes[pos++];
          len |= (b & 0x7f) << shift3;
          if ((b & 0x80) === 0) break;
          shift3 += 7;
        }
        if (len > limit - pos) return false;
        pos += len;
        break;
      }
      case 5:
        pos += 4; // 32-bit
        break;
      default:
        return false; // wire types 3/4 (groups) are deprecated — reject
    }
    if (pos > limit) return false;
    fields++;
  }
  return fields >= 4 && (pos === bytes.length || pos === limit);
}

/**
 * MBR partition-table validation: 0xAA55 at byte 510 plus four 16-byte
 * partition entries (status 0x00/0x80, sane LBA/sector arithmetic). The bare
 * 55AA magic already exists in the base pack at low specificity; this
 * structural check is what upgrades an image to "really partitioned".
 */
export function isMbrPartitionTable(bytes: Uint8Array): boolean {
  if (bytes.length < 512) return false;
  if (bytes[510] !== 0x55 || bytes[511] !== 0xaa) return false;
  let defined = 0;
  for (let i = 0; i < 4; i++) {
    const entry = 446 + i * 16;
    const status = bytes[entry];
    if (status !== 0x00 && status !== 0x80) return false;
    const type = bytes[entry + 4];
    const lba = (bytes[entry + 8] | (bytes[entry + 9] << 8) | (bytes[entry + 10] << 16) | (bytes[entry + 11] << 24)) >>> 0;
    const sectors = (bytes[entry + 12] | (bytes[entry + 13] << 8) | (bytes[entry + 14] << 16) | (bytes[entry + 15] << 24)) >>> 0;
    if (status === 0x80 && type !== 0) {
      if (lba < 1 || sectors < 1) return false;
      defined++;
    } else if (type !== 0) {
      defined++;
    }
  }
  return defined >= 1;
}

/**
 * UEFI image discrimination (PE/COFF spec §3.4.2): a PE whose optional-header
 * subsystem is 10 (EFI application), 11 (EFI boot-services driver), 12 (EFI
 * runtime driver) or 13 (EFI ROM). Returns the resolved kind or null.
 */
export function isUefiImage(bytes: Uint8Array): { kind: string; subsystem: number } | null {
  if (bytes.length < 0x40 || bytes[0] !== 0x4d || bytes[1] !== 0x5a) return null;
  const eLfanew = bytes[0x3c] | (bytes[0x3d] << 8) | (bytes[0x3e] << 16) | (bytes[0x3f] << 24);
  if (eLfanew <= 0 || eLfanew + 26 > bytes.length) return null;
  if (bytes[eLfanew] !== 0x50 || bytes[eLfanew + 1] !== 0x45 || bytes[eLfanew + 2] !== 0 || bytes[eLfanew + 3] !== 0) {
    return null;
  }
  // Subsystem lives at offset 68 of the optional header (PE32 and PE32+ alike).
  const subsystemOffset = eLfanew + 24 + 68;
  if (subsystemOffset + 2 > bytes.length) return null;
  const subsystem = bytes[subsystemOffset] | (bytes[subsystemOffset + 1] << 8);
  const kinds: Record<number, string> = {
    10: 'EFI application',
    11: 'EFI boot-services driver',
    12: 'EFI runtime driver',
    13: 'EFI ROM',
  };
  const kind = kinds[subsystem];
  return kind !== undefined ? { kind, subsystem } : null;
}

// ---------------------------------------------------------------------------
// Format-inspection helpers — deep fields behind signatures the base registry
// already owns (the extractFormatVersion / analyzer-helper tier)
// ---------------------------------------------------------------------------

/** DWG version string -> AutoCAD release (Open Design Alliance DWG spec). */
const DWG_VERSIONS: Readonly<Record<string, string>> = {
  AC1009: 'AutoCAD R11/R12',
  AC1012: 'AutoCAD R13',
  AC1014: 'AutoCAD R14',
  AC1015: 'AutoCAD 2000',
  AC1018: 'AutoCAD 2004',
  AC1021: 'AutoCAD 2007',
  AC1024: 'AutoCAD 2010',
  AC1027: 'AutoCAD 2013',
  AC1032: 'AutoCAD 2018',
};

/**
 * Resolve the AutoCAD release from the AC10xx version string at offset 0
 * (the base dwg-acXXXX signatures carry the magic; this maps it to the
 * human release for the pipeline formatVersion field).
 */
export function detectDwgVersion(bytes: Uint8Array): string | null {
  if (bytes.length < 6) return null;
  const tag = asciiWindow(bytes, 0, 6);
  return DWG_VERSIONS[tag] ?? null;
}

/**
 * POSIX ustar header checksum validation: the 512-byte header's checksum
 * field (offset 148, 8 bytes) must equal the byte sum of the header with the
 * checksum field read as spaces. Stronger than the bare magic at offset 257.
 */
export function tarHeaderChecksumValid(bytes: Uint8Array): boolean {
  if (bytes.length < 512) return false;
  let sum = 0;
  for (let i = 0; i < 512; i++) {
    sum += i >= 148 && i < 156 ? 0x20 : bytes[i]; // checksum field counts as spaces
  }
  const field = asciiWindow(bytes, 148, 8).trim();
  if (!/^\d+$/.test(field)) return false;
  const stored = parseInt(field, 8); // stored octal, per the tar header spec
  return stored === sum;
}

/**
 * LevelDB log-file structural check (LevelDB doc/log_format.h): a 7-byte
 * record header (crc32 + u16 length + type 1..4) whose first record length
 * is plausible and length+header stays inside the buffer. Fixed magic does
 * not exist — this is the documented detection route for .log/.MANIFEST.
 */
export function isLevelDbLog(bytes: Uint8Array): boolean {
  if (bytes.length < 7 + 1) return false;
  const length = bytes[4] | (bytes[5] << 8);
  const type = bytes[6];
  if (type < 1 || type > 4) return false; // FULL/FIRST/MIDDLE/LAST
  if (length === 0 && type !== 1) return false;
  if (7 + length > bytes.length) return false;
  // The first MANIFEST record is always a FULL SETTER record (type 1).
  return type === 1;
}

/**
 * iNES header inspection (Marat Fayzullin's iNES 1.0 spec): PRG/CHR 16 KiB
 * banks, the mapper nibbles packed into flags 6/7 and the mirroring bit.
 */
export function inspectInesHeader(bytes: Uint8Array): {
  prgBanks: number; chrBanks: number; mapper: number; mirroring: string; battery: boolean;
} | null {
  if (bytes.length < 16) return null;
  if (bytes[0] !== 0x4e || bytes[1] !== 0x45 || bytes[2] !== 0x53 || bytes[3] !== 0x1a) return null;
  const prgBanks = bytes[4];
  const chrBanks = bytes[5];
  const flags6 = bytes[6];
  const flags7 = bytes[7];
  const mapper = ((flags7 & 0xf0) >> 4) | (flags6 & 0xf0);
  return {
    prgBanks,
    chrBanks,
    mapper,
    mirroring: (flags6 & 0x01) === 0 ? 'horizontal' : 'vertical',
    battery: (flags6 & 0x02) !== 0,
  };
}

/** Game Boy cartridge-type table (Pan Docs — byte 0x147). */
const GB_CART_TYPES: Readonly<Record<number, string>> = {
  0x00: 'ROM only', 0x01: 'MBC1', 0x02: 'MBC1+RAM', 0x03: 'MBC1+RAM+battery',
  0x05: 'MBC2', 0x06: 'MBC2+battery', 0x08: 'ROM+RAM', 0x09: 'ROM+RAM+battery',
  0x0b: 'MMM01', 0x0c: 'MMM01+RAM', 0x0d: 'MMM01+RAM+battery',
  0x0f: 'MBC3+timer+battery', 0x10: 'MBC3+timer+RAM+battery', 0x11: 'MBC3',
  0x12: 'MBC3+RAM', 0x13: 'MBC3+RAM+battery', 0x19: 'MBC5', 0x1a: 'MBC5+RAM',
  0x1b: 'MBC5+RAM+battery', 0x1c: 'MBC5+rumble', 0x1d: 'MBC5+rumble+RAM',
  0x1e: 'MBC5+rumble+RAM+battery', 0x20: 'MBC6', 0x22: 'MBC7+sensor+RAM+battery',
  0xfc: 'Pocket Camera', 0xfd: 'Bandai TAMA5', 0xfe: 'HuC-3', 0xff: 'HuC-1+RAM+battery',
};

/** ROM-size code table (byte 0x148): 32 KiB << code, codes 5-8 beyond. */
function gbRomSize(code: number): number | null {
  if (code <= 8) return 32_768 << code;
  return null;
}

/**
 * Game Boy cartridge header inspection (Pan Docs): title (0x134-0x143), CGB
 * flag (0x143), cartridge type (0x147), ROM size (0x148) and the header
 * checksum at 0x14D validated against the XOR chain.
 */
export function inspectGameBoyHeader(bytes: Uint8Array): {
  title: string; cgb: boolean; cartridgeType: string; romBytes: number | null; checksumValid: boolean;
} | null {
  if (bytes.length < 0x150) return null;
  if (bytes[0x104] !== 0xce) return null; // logo prefix implied by the signature
  let title = '';
  for (let i = 0x134; i < 0x144 && bytes[i] !== 0; i++) {
    title += String.fromCharCode(bytes[i]);
  }
  const cgbFlag = bytes[0x143];
  const typeByte = bytes[0x147];
  let checksum = 0;
  for (let i = 0x134; i < 0x14d; i++) checksum = (checksum - bytes[i] - 1) & 0xff;
  return {
    title,
    cgb: cgbFlag === 0xc0 || cgbFlag === 0x80,
    cartridgeType: GB_CART_TYPES[typeByte] ?? `0x${typeByte.toString(16)}`,
    romBytes: gbRomSize(bytes[0x148]),
    checksumValid: checksum === bytes[0x14d],
  };
}

/**
 * GBA cartridge header inspection (GBATEK): 12-byte title at 0xA0, 4-char
 * game code at 0xAC, maker code at 0xB0 and version byte at 0xBC.
 */
export function inspectGbaHeader(bytes: Uint8Array): {
  title: string; gameCode: string; makerCode: string; version: number;
} | null {
  if (bytes.length < 0xBD) return null;
  if (bytes[4] !== 0x24) return null; // logo prefix implied by the signature
  let title = '';
  for (let i = 0xa0; i < 0xac && bytes[i] !== 0; i++) title += String.fromCharCode(bytes[i]);
  let gameCode = '';
  for (let i = 0xac; i < 0xb0; i++) gameCode += String.fromCharCode(bytes[i]);
  let makerCode = '';
  for (let i = 0xb0; i < 0xb2; i++) makerCode += String.fromCharCode(bytes[i]);
  return { title, gameCode, makerCode, version: bytes[0xbc] };
}

/**
 * sfnt table directory walk (Apple/MS TrueType + ISO/IEC 14496-22): the
 * table records (tag, checksum, offset, length) begin at offset 12. Returns
 * the table tags found, bounds-checked; empty when the buffer is not sfnt.
 */
export function listSfntTables(bytes: Uint8Array): readonly string[] {
  if (bytes.length < 12) return [];
  const numTables = (bytes[4] << 8) | bytes[5];
  if (numTables === 0 || numTables > 256) return [];
  const tags: string[] = [];
  for (let i = 0; i < numTables; i++) {
    const rec = 12 + i * 16;
    if (rec + 16 > bytes.length) break;
    const tag = asciiWindow(bytes, rec, 4);
    if (!/^[!-~]{4}$/.test(tag)) break; // table tags are printable ASCII
    const offset = ((bytes[rec + 8] << 24) | (bytes[rec + 9] << 16) | (bytes[rec + 10] << 8) | bytes[rec + 11]) >>> 0;
    const length = ((bytes[rec + 12] << 24) | (bytes[rec + 13] << 16) | (bytes[rec + 14] << 8) | bytes[rec + 15]) >>> 0;
    if (offset + length > bytes.length) continue; // tolerable: streamed fonts may truncate
    tags.push(tag);
  }
  return tags;
}

/**
 * Android boot image header inspection (AOSP bootimg.h, header v0-v2): the
 * ten size/address words after the 8-byte magic, plus the page-size and
 * header-version fields that discriminate v0/v1/v2.
 */
export function detectBootImgHeader(bytes: Uint8Array): {
  headerVersion: number; pageSize: number; kernelSize: number; ramdiskSize: number; secondSize: number;
} | null {
  if (bytes.length < 8 + 10 * 4) return null;
  for (let i = 0; i < 8; i++) {
    if (bytes[i] !== 'ANDROID!'.charCodeAt(i)) return null;
  }
  const u32 = (o: number): number => (bytes[o] | (bytes[o + 1] << 8) | (bytes[o + 2] << 16) | (bytes[o + 3] << 24)) >>> 0;
  const kernelSize = u32(8);
  const kernelAddr = u32(12);
  const ramdiskSize = u32(16);
  const ramdiskAddr = u32(20);
  const secondSize = u32(24);
  // Address sanity: kernel and ramdisk load addresses live in the 0x10000000
  // page (Qualcomm devices vary but stay above 0x08000000 in practice).
  if (kernelAddr < 0x00010000 && kernelAddr !== 0) return null;
  if (ramdiskAddr < 0x00010000 && ramdiskAddr !== 0) return null;
  if (kernelSize === 0 && ramdiskSize === 0 && secondSize === 0) return null;
  const pageSize = u32(36);
  const validPages = [0x800, 0x1000, 0x2000, 0x4000]; // spec: power-of-two 512..4096*2
  const pageOk = validPages.includes(pageSize);
  const headerVersion = bytes.length >= 40 * 4 + 4 ? u32(40) : 0;
  return {
    headerVersion: headerVersion <= 4 ? headerVersion : 0,
    pageSize: pageOk ? pageSize : 0,
    kernelSize,
    ramdiskSize,
    secondSize,
  };
}
