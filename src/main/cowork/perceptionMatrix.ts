import type { BoundingBox, PerceptionNode, PerceptionSnapshot } from './types'

export interface RawElementRepresentation {
  tag: string;
  id?: string;
  className?: string;
  role?: string;
  accessibleName?: string;
  rect: { x: number; y: number; width: number; height: number };
  value?: string;
  interactive: boolean;
}

export interface PerceptionViewport {
  width: number;
  height: number;
}

export interface SnapshotSource {
  viewport?: PerceptionViewport;
  activeUrl?: string;
  pageTitle?: string;
}

export class DomMatrix {
  public parseDomHierarchy(
    elements: RawElementRepresentation[],
    viewport?: PerceptionViewport
  ): PerceptionSnapshot {
    const nodes: PerceptionNode[] = [];

    for (let i = 0; i < elements.length; i++) {
      const el = elements[i];
      const bounds: BoundingBox = {
        top: el.rect.y,
        left: el.rect.x,
        width: el.rect.width,
        height: el.rect.height
      };

      const isText = el.tag.toLowerCase() === 'input' || el.tag.toLowerCase() === 'textarea' || el.role === 'textbox';

      nodes.push({
        nodeId: `node_${i}_${el.tag}`,
        tag: el.tag,
        role: el.role,
        accessibleName: el.accessibleName,
        bounds,
        isClickable: el.interactive || el.tag === 'button' || el.tag === 'a',
        isTextInput: isText,
        value: el.value
      });
    }

    return {
      timestamp: Date.now(),
      viewportWidth: viewport?.width ?? 0,
      viewportHeight: viewport?.height ?? 0,
      domTree: nodes
    };
  }

  public locateElementByIntent(snapshot: PerceptionSnapshot, query: string): PerceptionNode | null {
    const normalizedQuery = query.toLowerCase().trim();

    for (const node of snapshot.domTree) {
      if (node.accessibleName && node.accessibleName.toLowerCase() === normalizedQuery) {
        return node;
      }
    }

    for (const node of snapshot.domTree) {
      if (node.accessibleName && node.accessibleName.toLowerCase().includes(normalizedQuery)) {
        return node;
      }
    }

    for (const node of snapshot.domTree) {
      if (node.role && node.role.toLowerCase() === normalizedQuery) {
        return node;
      }
    }

    return null;
  }
}

/**
 * Snapshot builder for elements a caller actually observed.
 *
 * This class owns no browser. It cannot navigate, and it cannot see a page it
 * was not handed: `navigateTo` refuses, and `captureSnapshot` throws unless the
 * caller passes the real elements it read from the live page. The task browser
 * (`browserService` / `browserCraft`) is the only page source.
 */
export class BrowserLens {
  private domMatrix: DomMatrix;

  constructor() {
    this.domMatrix = new DomMatrix();
  }

  public async navigateTo(url: string): Promise<{
    success: boolean;
    url: string;
    status: number;
    reason?: string;
  }> {
    return {
      success: false,
      url,
      status: 0,
      reason:
        'BrowserLens does not control a browser. Open and navigate the task browser instead ' +
        '(browser_open or stage_navigate), then pass the observed elements to captureSnapshot.'
    };
  }

  public captureSnapshot(
    elements?: RawElementRepresentation[],
    source: SnapshotSource = {}
  ): PerceptionSnapshot {
    if (!Array.isArray(elements)) {
      throw new Error(
        'captureSnapshot requires the real DOM elements observed in the task browser. ' +
          'Use browserCraft.observe(scope, intent) or browserService.evaluate() and pass the result.'
      );
    }

    const snapshot = this.domMatrix.parseDomHierarchy(elements, source.viewport);
    snapshot.activeUrl = source.activeUrl;
    snapshot.pageTitle = source.pageTitle;
    return snapshot;
  }

  public getDomMatrix(): DomMatrix {
    return this.domMatrix;
  }
}
