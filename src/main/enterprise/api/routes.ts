/**
 * SelfImpulse Enterprise Agent Platform
 * src/api/routes.ts
 *
 * The operator API route table: every route declares its method, path,
 * required role (RBAC at the transport edge), risk tier (HITL for
 * mutating admin operations) and handler signature. Transports (HTTP,
 * gRPC, CLI) map this table mechanically.
 */

import type { Principal } from './principal.js';

/** Flattened route description for docs generation. */
export interface RouteDescription {
  method: string;
  path: string;
  riskTier: string;
  roles: string[];
  description: string;
}

export type HttpMethod = 'GET' | 'POST';

export interface ApiRoute<Req, Res> {
  method: HttpMethod;
  path: string;
  description: string;
  /** Roles allowed to invoke; empty = any authenticated principal. */
  requiredRoles: readonly string[];
  /** Mutating admin routes are high-tier (HITL applies where wired). */
  riskTier: 'low' | 'medium' | 'high' | 'critical';
  handler: (request: Req, principal: Principal) => Promise<Res>;
}

/** The platform route registry (populated by the API server assembly). */
export class RouteRegistry {
  private readonly routes: Array<{ method: HttpMethod; path: string; requiredRoles: readonly string[]; riskTier: string; description: string }> = [];

  register<Req, Res>(route: ApiRoute<Req, Res>): void {
    this.routes.push({
      method: route.method,
      path: route.path,
      requiredRoles: route.requiredRoles,
      riskTier: route.riskTier,
      description: route.description,
    });
  }

  /** Whether a principal may invoke a path (transport-edge RBAC). */
  authorize(path: string, method: HttpMethod, principal: Principal): { allowed: boolean; reason?: string } {
    const route = this.routes.find((r) => r.path === path && r.method === method);
    if (!route) return { allowed: false, reason: 'no such route' };
    if (route.requiredRoles.length === 0) return { allowed: true };
    const allowed = route.requiredRoles.some((role) => principal.groups.includes(role));
    return allowed ? { allowed: true } : { allowed: false, reason: 'role not permitted' };
  }

  /** OpenAPI-ish listing for docs generation. */
  describe(): readonly RouteDescription[] {
    return this.routes.map((r) => ({
      method: r.method,
      path: r.path,
      riskTier: r.riskTier,
      roles: [...r.requiredRoles],
      description: r.description,
    }));
  }
}
