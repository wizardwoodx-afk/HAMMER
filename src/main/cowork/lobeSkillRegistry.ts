
export interface CoworkSkillDefinition {
  id: string;
  name: string;
  description: string;
  category: string;
  tags: string[];
  source: 'marketplace' | 'builtin' | 'community';
  modality: 'tool' | 'cognitive' | 'kinetic' | 'perception';
  manifestUrl?: string | null;
  toolSchema?: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
}

export interface SkillSearchResult {
  skill: CoworkSkillDefinition;
  matchScore: number;
}

export class LobeSkillRegistry {
  private skillsMap: Map<string, CoworkSkillDefinition> = new Map();
  private categoryIndex: Map<string, Set<string>> = new Map();
  private tagIndex: Map<string, Set<string>> = new Map();

  constructor() {
    this.initializeBuiltinSkills();
  }


  public registerSkill(skill: CoworkSkillDefinition): void {
    const idKey = skill.id.toLowerCase();
    this.skillsMap.set(idKey, skill);

    const cat = (skill.category || 'general').toLowerCase();
    if (!this.categoryIndex.has(cat)) {
      this.categoryIndex.set(cat, new Set());
    }
    this.categoryIndex.get(cat)!.add(idKey);

    if (Array.isArray(skill.tags)) {
      for (const t of skill.tags) {
        const tagKey = t.toLowerCase();
        if (!this.tagIndex.has(tagKey)) {
          this.tagIndex.set(tagKey, new Set());
        }
        this.tagIndex.get(tagKey)!.add(idKey);
      }
    }
  }

  public getSkill(id: string): CoworkSkillDefinition | undefined {
    return this.skillsMap.get(id.toLowerCase());
  }

  public searchSkills(query: string, maxResults: number = 15): SkillSearchResult[] {
    const q = query.toLowerCase().trim();
    const results: SkillSearchResult[] = [];

    for (const skill of this.skillsMap.values()) {
      let score = 0;

      if (skill.name.toLowerCase() === q) {
        score += 100;
      } else if (skill.name.toLowerCase().includes(q)) {
        score += 50;
      }

      if (skill.tags.some(t => t.toLowerCase() === q)) {
        score += 40;
      } else if (skill.tags.some(t => t.toLowerCase().includes(q))) {
        score += 20;
      }

      if (skill.description.toLowerCase().includes(q)) {
        score += 15;
      }

      if (skill.category.toLowerCase().includes(q)) {
        score += 10;
      }

      if (score > 0) {
        results.push({ skill, matchScore: score });
      }
    }

    return results
      .sort((a, b) => b.matchScore - a.matchScore)
      .slice(0, maxResults);
  }

  public getSkillsByCategory(category: string): CoworkSkillDefinition[] {
    const ids = this.categoryIndex.get(category.toLowerCase());
    if (!ids) return [];
    return Array.from(ids).map(id => this.skillsMap.get(id)!).filter(Boolean);
  }

  public listCategories(): string[] {
    return Array.from(this.categoryIndex.keys()).sort();
  }

  public getTotalSkillCount(): number {
    return this.skillsMap.size;
  }

  public getAllSkills(): CoworkSkillDefinition[] {
    return Array.from(this.skillsMap.values());
  }

  public resolveToolSchema(skillId: string): Record<string, unknown> | null {
    const skill = this.getSkill(skillId);
    if (!skill) return null;

    if (skill.toolSchema) {
      return {
        type: 'function',
        function: {
          name: skill.toolSchema.name,
          description: skill.toolSchema.description,
          parameters: skill.toolSchema.parameters
        }
      };
    }

    const sanitizedName = skill.id.replace(/[^a-zA-Z0-9_]/g, '_');
    return {
      type: 'function',
      function: {
        name: sanitizedName,
        description: `${skill.name}: ${skill.description}`,
        parameters: {
          type: 'object',
          properties: {
            input: {
              type: 'string',
              description: `Parameters or prompt for ${skill.name}`
            }
          },
          required: ['input']
        }
      }
    };
  }

  private initializeBuiltinSkills(): void {
    const builtins: CoworkSkillDefinition[] = [
      {
        id: 'skill_builtin_code_interpreter',
        name: 'Sandboxed Code Interpreter',
        description: 'Executes JavaScript, TypeScript, Python, and shell commands in an isolated memory container.',
        category: 'development',
        tags: ['code', 'python', 'javascript', 'exec'],
        source: 'builtin',
        modality: 'tool'
      },
      {
        id: 'skill_builtin_dom_inspection',
        name: 'Perception DOM Inspector',
        description: 'Parses live web browser pages into accessibility trees and locates clickable elements.',
        category: 'automation',
        tags: ['browser', 'dom', 'crawler', 'scraping'],
        source: 'builtin',
        modality: 'perception'
      },
      {
        id: 'skill_builtin_kinetic_input',
        name: 'OS Kinetic Actuation',
        description: 'Performs natural human-like mouse trajectories, clicks, keyboard entries, and window focus.',
        category: 'system',
        tags: ['mouse', 'keyboard', 'os', 'computer-use'],
        source: 'builtin',
        modality: 'kinetic'
      },
      {
        id: 'skill_builtin_generative_surface',
        name: 'Agent UI Surface Streamer',
        description: 'Streams real-time dynamic UI components, approval dialogues, and data grids.',
        category: 'interface',
        tags: ['ui', 'streaming', 'ag-ui', 'cards'],
        source: 'builtin',
        modality: 'tool'
      },
      {
        id: 'skill_lobe_web_search',
        name: 'Web Intelligence Search',
        description: 'Real-time multi-source web crawler and search engine with structured synthesis.',
        category: 'productivity',
        tags: ['search', 'crawler', 'research', 'google'],
        source: 'marketplace',
        modality: 'tool'
      },
      {
        id: 'skill_lobe_anydocs_scraper',
        name: 'AnyDocs Documentation Importer',
        description: 'Recursively crawls API docs and online libraries into clean Markdown artifacts.',
        category: 'development',
        tags: ['docs', 'scraper', 'firecrawl', 'markdown'],
        source: 'marketplace',
        modality: 'tool'
      },
      {
        id: 'skill_lobe_sql_database',
        name: 'SQL Database Explorer',
        description: 'Connects to SQLite, PostgreSQL, and MySQL to inspect schemas and run analytical queries.',
        category: 'development',
        tags: ['sql', 'database', 'sqlite', 'postgres'],
        source: 'marketplace',
        modality: 'tool'
      },
      {
        id: 'skill_lobe_github_ops',
        name: 'GitHub Repository Operations',
        description: 'Manages pull request reviews, issue tracking, diff inspection, and commit logs.',
        category: 'development',
        tags: ['github', 'git', 'pr', 'code-review'],
        source: 'marketplace',
        modality: 'tool'
      },
      {
        id: 'skill_lobe_docker_orchestrator',
        name: 'Docker & Container Pilot',
        description: 'Inspects running containers, parses docker-compose files, and checks image builds.',
        category: 'development',
        tags: ['docker', 'containers', 'devops'],
        source: 'marketplace',
        modality: 'tool'
      },
      {
        id: 'skill_lobe_figma_tokens',
        name: 'Figma Design Tokens Inspector',
        description: 'Inspects Figma design files to extract token hierarchies, color codes, and CSS variables.',
        category: 'design',
        tags: ['figma', 'tokens', 'css', 'design-system'],
        source: 'marketplace',
        modality: 'tool'
      },
      {
        id: 'skill_lobe_design_system',
        name: 'W3C Design Token Architect',
        description: 'Generates cohesive design tokens, typography scales, and theme color palettes.',
        category: 'design',
        tags: ['tokens', 'w3c', 'theme', 'ui-ux'],
        source: 'marketplace',
        modality: 'tool'
      },
      {
        id: 'skill_lobe_oklch_colors',
        name: 'OKLCH Color Palette Generator',
        description: 'Calculates perceptually uniform OKLCH color palettes with APCA contrast checking.',
        category: 'design',
        tags: ['color', 'oklch', 'contrast', 'accessibility'],
        source: 'marketplace',
        modality: 'tool'
      },
      {
        id: 'skill_lobe_audio_whisper',
        name: 'Whisper Audio Transcriber',
        description: 'Transcribes voice notes, meeting recordings, and audio files with timestamps.',
        category: 'productivity',
        tags: ['audio', 'whisper', 'speech-to-text', 'transcription'],
        source: 'marketplace',
        modality: 'tool'
      },
      {
        id: 'skill_lobe_document_rag',
        name: 'Local Document Semantic RAG',
        description: 'Performs dense vector embeddings and semantic similarity retrieval over local folders.',
        category: 'analysis',
        tags: ['rag', 'embedding', 'vector', 'search'],
        source: 'marketplace',
        modality: 'tool'
      },
      {
        id: 'skill_lobe_pdf_office_parser',
        name: 'Multimodal PDF & Office Parser',
        description: 'Extracts tabular data, headers, and text from PDF, DOCX, XLSX, and PPTX documents.',
        category: 'analysis',
        tags: ['pdf', 'office', 'docx', 'xlsx'],
        source: 'marketplace',
        modality: 'tool'
      },
      {
        id: 'skill_lobe_wolfram_math',
        name: 'Wolfram Computational Calculus',
        description: 'Solves complex symbolic mathematics, calculus, scientific formulas, and physics queries.',
        category: 'analysis',
        tags: ['math', 'wolfram', 'calculus', 'physics'],
        source: 'marketplace',
        modality: 'tool'
      },
      {
        id: 'skill_lobe_arxiv_scholar',
        name: 'ArXiv Academic Research Scholar',
        description: 'Searches ArXiv academic papers, synthesizes paper abstracts, and outputs BibTeX citations.',
        category: 'analysis',
        tags: ['arxiv', 'academic', 'research', 'papers'],
        source: 'marketplace',
        modality: 'tool'
      },
      {
        id: 'skill_lobe_antv_charts',
        name: 'AntV Dynamic Chart Visualizer',
        description: 'Renders dynamic interactive bar, line, scatter, radar, and pie charts.',
        category: 'creative',
        tags: ['charts', 'antv', 'dataviz', 'visualization'],
        source: 'marketplace',
        modality: 'tool'
      },
      {
        id: 'skill_lobe_mermaid_diagrams',
        name: 'Mermaid Diagram & Architecture Architect',
        description: 'Generates clean, verified Mermaid flowcharts, sequence diagrams, and class models.',
        category: 'creative',
        tags: ['mermaid', 'diagrams', 'flowchart', 'architecture'],
        source: 'marketplace',
        modality: 'tool'
      },
      {
        id: 'skill_lobe_flux_images',
        name: 'Multimodal Image Asset Generator',
        description: 'Generates UI illustrations, icons, marketing graphics, and mockups.',
        category: 'creative',
        tags: ['image', 'flux', 'art', 'graphics'],
        source: 'marketplace',
        modality: 'tool'
      },
      {
        id: 'skill_lobe_obscura_browser',
        name: 'Obscura Headless Browser Engine',
        description: 'Ultra-fast Rust-native browser engine (30MB RAM) for high-speed scraping and navigation.',
        category: 'automation',
        tags: ['browser', 'obscura', 'rust', 'cdp', 'stealth'],
        source: 'marketplace',
        modality: 'tool'
      },
      {
        id: 'skill_lobe_cron_scheduler',
        name: 'Autonomous Cron Job Automator',
        description: 'Schedules recurring agent background jobs and persistent routine checks.',
        category: 'automation',
        tags: ['cron', 'scheduler', 'automation', 'tasks'],
        source: 'marketplace',
        modality: 'tool'
      },
      {
        id: 'skill_lobe_security_auditor',
        name: 'Security Vulnerability Auditor',
        description: 'Scans source code for hardcoded secrets, injection vulnerabilities, and CVE risks.',
        category: 'development',
        tags: ['security', 'audit', 'cve', 'vulnerabilities'],
        source: 'marketplace',
        modality: 'tool'
      },
      {
        id: 'skill_lobe_csv_analytics',
        name: 'CSV & Dataframe Analytics Explorer',
        description: 'Computes descriptive statistics, column distributions, correlations, and dataset summaries.',
        category: 'analysis',
        tags: ['csv', 'data', 'dataframe', 'statistics'],
        source: 'marketplace',
        modality: 'tool'
      }
    ];

    for (const b of builtins) {
      this.registerSkill(b);
    }
  }
}
