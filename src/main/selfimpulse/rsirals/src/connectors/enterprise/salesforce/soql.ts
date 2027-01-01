/**
 * SOQL query builder + executor (enterprise salesforce): a typed builder
 * covering SELECT / FROM / WHERE (comparison, IN, LIKE, NULL, ranges) /
 * ORDER BY / LIMIT / OFFSET with SOQL string-literal escaping, relation
 * traversal (Account.Name), aggregates (COUNT), and the URL encoding for the
 * REST query endpoint. Executor runs the built query through the client.
 */
import { ConnectorValidationError } from '../../core/errors/index.js';

/** Comparison operators SOQL supports in WHERE. */
export type SoqlOperator = '=' | '!=' | '<' | '<=' | '>' | '>=' | 'LIKE' | 'IN' | 'NOT IN' | 'INCLUDES' | 'EXCLUDES';

/** One WHERE condition. */
export interface SoqlCondition {
  /** Field path, e.g. 'Name' or 'Account.Owner.Name'. */
  field: string;
  op: SoqlOperator;
  /** String / number / boolean literal, array for IN-style ops, null for null checks. */
  value: string | number | boolean | null | ReadonlyArray<string | number>;
}

/** Field with optional aggregate: COUNT(), COUNT(Id), SUM(Amount)... */
export type SoqlField = string | { aggregate: 'COUNT' | 'SUM' | 'AVG' | 'MIN' | 'MAX'; arg?: string; alias?: string };

/** ORDER BY direction. */
export interface SoqlOrder {
  field: string;
  direction?: 'ASC' | 'DESC';
  nulls?: 'FIRST' | 'LAST';
}

/** A fully-specified SOQL query. */
export interface SoqlQuery {
  fields: readonly SoqlField[];
  object: string;
  where?: readonly SoqlCondition[];
  groupBy?: readonly string[];
  having?: readonly SoqlCondition[];
  orderBy?: readonly SoqlOrder[];
  limit?: number;
  offset?: number;
}

/** Escape a SOQL string literal: single quotes doubled, backslash cleaned. */
export function escapeSoqlString(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/'/g, "''");
}

/** Render one literal (quotes strings, null, booleans, IN-lists). */
function renderValue(value: SoqlCondition['value']): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) {
    return `(${value.map((v) => (typeof v === 'string' ? `'${escapeSoqlString(v)}'` : String(v))).join(', ')})`;
  }
  if (typeof value === 'string') return `'${escapeSoqlString(value)}'`;
  return String(value);
}

/** Render a WHERE/HAVING condition. */
export function renderCondition(condition: SoqlCondition): string {
  if (condition.value === null) {
    if (condition.op === '=') return `${condition.field} = null`;
    if (condition.op === '!=') return `${condition.field} != null`;
    throw new ConnectorValidationError(`SOQL operator '${condition.op}' cannot take null (use = / !=)`, 'salesforce', [
      { path: 'op', message: `invalid with null: ${condition.op}` },
    ]);
  }
  if ((condition.op === 'IN' || condition.op === 'NOT IN' || condition.op === 'INCLUDES' || condition.op === 'EXCLUDES') && !Array.isArray(condition.value)) {
    throw new ConnectorValidationError(`SOQL operator '${condition.op}' requires an array value`, 'salesforce', [
      { path: 'value', message: `${condition.op} needs an array` },
    ]);
  }
  return `${condition.field} ${condition.op} ${renderValue(condition.value)}`;
}

/** Render one field (plain path or aggregate). */
function renderField(field: SoqlField): string {
  if (typeof field === 'string') return field;
  const arg = field.arg !== undefined ? field.arg : 'Id';
  return field.alias !== undefined ? `${field.aggregate}(${arg}) ${field.alias}` : `${field.aggregate}(${arg})`;
}

/** Render the full SOQL statement. */
export function buildSoql(query: SoqlQuery): string {
  if (query.fields.length === 0) {
    throw new ConnectorValidationError('SOQL query needs at least one field', 'salesforce', [{ path: 'fields', message: 'empty' }]);
  }
  const parts: string[] = [];
  parts.push(`SELECT ${query.fields.map(renderField).join(', ')}`);
  parts.push(`FROM ${query.object}`);
  if (query.where !== undefined && query.where.length > 0) {
    parts.push(`WHERE ${query.where.map(renderCondition).join(' AND ')}`);
  }
  if (query.groupBy !== undefined && query.groupBy.length > 0) {
    parts.push(`GROUP BY ${query.groupBy.join(', ')}`);
    if (query.having !== undefined && query.having.length > 0) {
      parts.push(`HAVING ${query.having.map(renderCondition).join(' AND ')}`);
    }
  }
  if (query.orderBy !== undefined && query.orderBy.length > 0) {
    parts.push(
      `ORDER BY ${query.orderBy.map((o) => `${o.field}${o.direction !== undefined ? ` ${o.direction}` : ''}${o.nulls !== undefined ? ` NULLS ${o.nulls}` : ''}`).join(', ')}`,
    );
  }
  if (query.limit !== undefined) {
    if (!Number.isInteger(query.limit) || query.limit <= 0) {
      throw new ConnectorValidationError(`SOQL LIMIT must be a positive integer (got ${query.limit})`, 'salesforce', [{ path: 'limit', message: 'invalid' }]);
    }
    parts.push(`LIMIT ${query.limit}`);
  }
  if (query.offset !== undefined) {
    if (!Number.isInteger(query.offset) || query.offset < 0) {
      throw new ConnectorValidationError(`SOQL OFFSET must be a non-negative integer (got ${query.offset})`, 'salesforce', [{ path: 'offset', message: 'invalid' }]);
    }
    parts.push(`OFFSET ${query.offset}`);
  }
  return parts.join(' ');
}

/** URL-encode a SOQL statement for the REST query endpoint. */
export function soqlToQueryParams(soql: string): string {
  return encodeURIComponent(soql);
}

/** Fluent builder over SoqlQuery. */
export class SoqlBuilder {
  private readonly fields: SoqlField[] = [];
  private conditions: SoqlCondition[] = [];
  private orders: SoqlOrder[] = [];
  private groupFields: string[] = [];
  private limitValue?: number;
  private offsetValue?: number;

  constructor(private readonly object: string) {}

  /** Add a plain field or relation path. */
  select(...fields: string[]): this {
    this.fields.push(...fields);
    return this;
  }

  /** Add an aggregate field (COUNT(Id) total). */
  aggregate(aggregate: 'COUNT' | 'SUM' | 'AVG' | 'MIN' | 'MAX', arg?: string, alias?: string): this {
    this.fields.push({ aggregate, arg, alias });
    return this;
  }

  where(field: string, op: SoqlOperator, value: SoqlCondition['value']): this {
    this.conditions.push({ field, op, value });
    return this;
  }

  whereIn(field: string, values: ReadonlyArray<string | number>): this {
    this.conditions.push({ field, op: 'IN', value: values });
    return this;
  }

  whereLike(field: string, pattern: string): this {
    this.conditions.push({ field, op: 'LIKE', value: pattern });
    return this;
  }

  whereNull(field: string): this {
    this.conditions.push({ field, op: '=', value: null });
    return this;
  }

  groupBy(...fields: string[]): this {
    this.groupFields.push(...fields);
    return this;
  }

  orderBy(field: string, direction?: 'ASC' | 'DESC', nulls?: 'FIRST' | 'LAST'): this {
    this.orders.push({ field, direction, nulls });
    return this;
  }

  limit(n: number): this {
    this.limitValue = n;
    return this;
  }

  offset(n: number): this {
    this.offsetValue = n;
    return this;
  }

  /** Render the final SOQL statement. */
  build(): string {
    return buildSoql({
      fields: this.fields,
      object: this.object,
      where: this.conditions,
      groupBy: this.groupFields,
      orderBy: this.orders,
      limit: this.limitValue,
      offset: this.offsetValue,
    });
  }
}
