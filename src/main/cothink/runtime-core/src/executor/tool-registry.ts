import { err, ok, ErrorCode, engineError, type Result } from '../../../kernel/src/foundation.js';

/** Safety classes, ordered from safest to most invasive. */
export const ToolSafetyClass = {
  Local: 'local',
  Net: 'net',
  Message: 'message',
  File: 'file',
  System: 'system',
} as const;

export type ToolSafetyClassValue = (typeof ToolSafetyClass)[keyof typeof ToolSafetyClass];

/** Blast radius mirrors the autonomy gate vocabulary. */
export type ToolBlastRadius = 'none' | 'single' | 'shared' | 'irreversible';

/** A validated tool argument set is just a record; validation is the tool's job. */
export type ToolArgs = Readonly<Record<string, unknown>>;

/** Lightweight field validator: returns an issue string or null. */
export type FieldValidator = (value: unknown) => string | null;

export interface ToolFieldSpec {
  readonly name: string;
  readonly required: boolean;
  readonly validate: FieldValidator;
  readonly description: string;
}

/** The executable unit. */
export interface ToolDefinition {
  /** Fully qualified name, e.g. "calendar.create-event". */
  readonly name: string;
  /** One-line description used by planners. */
  readonly description: string;
  /** Safety class for gating. */
  readonly safety: ToolSafetyClassValue;
  /** Blast radius for the autonomy gate. */
  readonly blastRadius: ToolBlastRadius;
  /** Estimated spoon cost (energy model). */
  readonly spoonCost: number;
  /** True when the tool only reads. */
  readonly readOnly: boolean;
  /** Field specs validated before invoke. */
  readonly fields: readonly ToolFieldSpec[];
  /** Rehearse without side effects. */
  dryRun(args: ToolArgs): Promise<Result<Readonly<Record<string, unknown>>>>;
  /** Perform the work. */
  execute(args: ToolArgs): Promise<Result<unknown>>;
}

export interface RegisterToolOptions {
  /** Replace an existing registration with the same name (default false). */
  readonly overwrite?: boolean;
}

/** Registry for tools with collision protection and lookup helpers. */
export class ToolRegistry {
  private readonly tools = new Map<string, ToolDefinition>();
  private readonly namespaces = new Set<string>();

  register(tool: ToolDefinition, options: RegisterToolOptions = {}): Result<void> {
    if (!isValidToolName(tool.name)) {
      return err(engineError('tools', ErrorCode.InvalidInput, `invalid tool name "${tool.name}" — expected "namespace.action"`));
    }
    if (!options.overwrite && this.tools.has(tool.name)) {
      return err(engineError('tools', ErrorCode.Conflict, `tool "${tool.name}" is already registered`));
    }
    for (const field of tool.fields) {
      if (tool.fields.filter((f) => f.name === field.name).length > 1) {
        return err(engineError('tools', ErrorCode.InvalidInput, `tool "${tool.name}" has duplicate field "${field.name}"`));
      }
    }
    this.tools.set(tool.name, tool);
    this.namespaces.add(tool.name.split('.')[0]!);
    return ok(undefined);
  }

  /** Lookup by exact name. */
  get(name: string): ToolDefinition | null {
    return this.tools.get(name) ?? null;
  }

  /** All tools in a namespace. */
  byNamespace(namespace: string): readonly ToolDefinition[] {
    const prefix = `${namespace}.`;
    return [...this.tools.values()].filter((t) => t.name.startsWith(prefix));
  }

  /** Every registered tool (deterministic order). */
  all(): readonly ToolDefinition[] {
    return [...this.tools.values()].sort((a, b) => a.name.localeCompare(b.name));
  }

  /** Registered namespaces. */
  namespacesList(): readonly string[] {
    return [...this.namespaces].sort();
  }

  /** Registry size. */
  get size(): number {
    return this.tools.size;
  }

  /** Planners: the subset that is safe to auto-run under a given blast ceiling. */
  autoRunnable(blastCeiling: ToolBlastRadius): readonly ToolDefinition[] {
    const order: Record<ToolBlastRadius, number> = { none: 0, single: 1, shared: 2, irreversible: 3 };
    const ceiling = order[blastCeiling];
    return this.all().filter((t) => order[t.blastRadius] <= ceiling);
  }

  /** Validate arguments against a tool's field specs. */
  validateArgs(tool: ToolDefinition, args: ToolArgs): Result<void> {
    for (const field of tool.fields) {
      const value = args[field.name];
      const present = value !== undefined && value !== null;
      if (field.required && !present) {
        return err(engineError('tools', ErrorCode.InvalidInput, `tool "${tool.name}" missing required field "${field.name}"`));
      }
      if (present) {
        const issue = field.validate(value);
        if (issue) {
          return err(engineError('tools', ErrorCode.InvalidInput, `tool "${tool.name}" field "${field.name}": ${issue}`));
        }
      }
    }
    return ok(undefined);
  }
}

/** Common field validators. */
export const FieldChecks = {
  string(min: number, max: number): FieldValidator {
    return (value) => {
      if (typeof value !== 'string') return 'expected a string';
      if (value.length < min) return `shorter than ${min} chars`;
      if (value.length > max) return `longer than ${max} chars`;
      return null;
    };
  },
  number(min: number, max: number): FieldValidator {
    return (value) => {
      if (typeof value !== 'number' || Number.isNaN(value)) return 'expected a finite number';
      if (value < min || value > max) return `outside [${min}, ${max}]`;
      return null;
    };
  },
  boolean: ((value: unknown): string | null => (typeof value === 'boolean' ? null : 'expected a boolean')) as FieldValidator,
  enumOf(allowed: readonly string[]): FieldValidator {
    return (value) => (typeof value === 'string' && allowed.includes(value) ? null : `expected one of: ${allowed.join(', ')}`);
  },
  epochMs: ((value: unknown): string | null => {
    if (typeof value !== 'number' || !Number.isFinite(value)) return 'expected epoch ms number';
    return value < 0 ? 'cannot be negative' : null;
  }) as FieldValidator,
  stringList(maxItems: number, maxLen: number): FieldValidator {
    return (value) => {
      if (!Array.isArray(value)) return 'expected an array of strings';
      if (value.length > maxItems) return `more than ${maxItems} items`;
      return value.every((v) => typeof v === 'string' && v.length <= maxLen) ? null : 'items must be short strings';
    };
  },
} as const;

function isValidToolName(name: string): boolean {
  return /^[a-z][a-z0-9-]*\.[a-z][a-z0-9-]*$/.test(name);
}
