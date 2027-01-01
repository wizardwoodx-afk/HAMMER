import { describe, it, expect, vi } from 'vitest'
import {
  coworkKineticActuateTool,
  coworkPerceiveDomTool,
  coworkQuarantineCheckTool,
  coworkTools
} from './coworkTools'
import { getBuiltinTools } from './index'
import type { ToolContext } from './types'

const browserMock = vi.hoisted(() => ({ peek: vi.fn() }))
const craftMock = vi.hoisted(() => ({ navigate: vi.fn(), observe: vi.fn() }))

vi.mock('../../services/browser', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../services/browser')>()
  return { ...actual, browserService: { ...actual.browserService, peek: browserMock.peek } }
})
vi.mock('../../services/browserCraft', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../services/browserCraft')>()
  return {
    ...actual,
    browserCraft: { ...actual.browserCraft, navigate: craftMock.navigate, observe: craftMock.observe }
  }
})

describe('Cowork Agent Tools in SelfImpulse', () => {
  const dummyCtx: ToolContext = {
    task: { id: 't1', mode: 'cowork', permissionMode: 'auto' } as unknown as ToolContext['task'],
    workspace: '/tmp',
    roots: ['/tmp'],
    allowShell: true,
    addArtifact: async () => null,
    setBrowser: () => {},
    setPlan: () => {},
    toast: () => {}
  };

  it('exports the 8 real cowork tools and never re-adds the phantom catalog', () => {
    expect(coworkTools.length).toBe(8);

    const taskTools = getBuiltinTools('cowork');
    expect(taskTools.some(t => t.name === 'cowork_kinetic_actuate')).toBe(true);
    expect(taskTools.some(t => t.name === 'cowork_perceive_dom')).toBe(true);
    expect(taskTools.some(t => t.name === 'cowork_quarantine_check')).toBe(true);

    const chatTools = getBuiltinTools('chat');
    expect(chatTools.some(t => t.name === 'cowork_perceive_dom')).toBe(true);

    /* cowork_search_skills read a static JSON of 545 marketplace names that
     * nothing could install or run, and reported them to the model as
     * `totalAvailable`. It must stay gone. */
    expect(taskTools.some(t => t.name === 'cowork_search_skills')).toBe(false);
    expect(chatTools.some(t => t.name === 'cowork_search_skills')).toBe(false);
  });

  it('executes cowork_kinetic_actuate successfully', async () => {
    const res = await coworkKineticActuateTool.execute(
      {
        action: 'click',
        coordinates: { x: 100, y: 200, normalized: false }
      },
      dummyCtx
    );

    expect(res.isError).toBeFalsy();
    const parsed = JSON.parse(res.content);
    expect(parsed.status).toBe('success');
    expect(parsed.currentCursor.x).toBe(100);
    expect(parsed.currentCursor.y).toBe(200);
  });

  it('refuses to invent a page when none is open', async () => {
    browserMock.peek.mockResolvedValueOnce(null)

    const res = await coworkPerceiveDomTool.execute({ queryIntent: 'Execute Task' }, dummyCtx)

    expect(res.isError).toBe(true)
    expect(res.content).toContain('No task browser page is open')
  })

  it('locates a target in the page the browser actually reports', async () => {
    browserMock.peek.mockResolvedValueOnce({ url: 'https://example.com', title: 'Example' })
    craftMock.observe.mockResolvedValueOnce({
      url: 'https://example.com',
      title: 'Example',
      count: 3,
      elements: [
        {
          tag: 'button',
          role: 'button',
          accessibleName: 'Execute Task',
          selector: '#run',
          score: 0.9
        },
        { tag: 'a', role: 'link', accessibleName: 'Docs', selector: '#docs', score: 0 }
      ]
    })

    const res = await coworkPerceiveDomTool.execute({ queryIntent: 'Execute Task' }, dummyCtx)

    expect(res.isError).toBeFalsy()
    const parsed = JSON.parse(res.content)
    expect(parsed.totalNodes).toBe(3)
    expect(parsed.locatedElement.accessibleName).toBe('Execute Task')
  })

  it('executes cowork_quarantine_check for security evaluation', async () => {
    const safeRes = await coworkQuarantineCheckTool.execute(
      {
        modality: 'cognitive',
        actionName: 'reasoning_evaluation',
        payload: { hypothesis: 'step-1' }
      },
      dummyCtx
    );

    const safeParsed = JSON.parse(safeRes.content);
    expect(safeParsed.allowed).toBe(true);

    const riskRes = await coworkQuarantineCheckTool.execute(
      {
        modality: 'tool',
        actionName: 'exec',
        payload: { cmd: 'rm -rf /' }
      },
      dummyCtx
    );

    const riskParsed = JSON.parse(riskRes.content);
    expect(riskParsed.allowed).toBe(false);
    expect(riskParsed.reason).toContain('Denied by rule');
  });
});
