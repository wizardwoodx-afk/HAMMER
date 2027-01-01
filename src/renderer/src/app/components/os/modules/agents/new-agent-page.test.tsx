import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { engineSummary } from "@shared/engines";
import { useOsBoot } from "@/lib/stores/os-boot-store";
import type { BootData } from "@/lib/stores/os-boot-store";
import type { OsModel, OsProvider } from "@/lib/types/selfimpulse";
import { CAST } from "./faces/cast";
import { BODIES, DYES, DYE_IDS, faceForName, readFace, writeFace } from "./faces/spec";
import { modelQuickPicks, NewAgentPage } from "./new-agent-page";

/* ============================================================================
   The New agent page: the name-driven avatar preview and its optional tone /
   shape overrides, the identity fields, the real model picker, the one-time
   Engine choice, and the real create bridge.
   ========================================================================= */

const MODEL: OsModel = {
  id: "mdl_1",
  name: "claude-sonnet-4-5",
  providerId: "prov_1",
  contextWindow: 200_000,
  maxOutputTokens: 8_000,
  pricing: { input: 3, output: 15 },
  speedTokensPerSec: 60,
  capabilities: ["text", "tools", "reasoning"],
  tier: "frontier",
  releasedAt: new Date(0).toISOString(),
};

const PROVIDER: OsProvider = {
  id: "prov_1",
  name: "Studio",
  slug: "studio",
  status: "connected",
  authKind: "api_key",
  hasCredential: true,
  defaultBaseUrl: "https://api.example.test",
  modelsCount: 1,
  spendMonth: 0,
  latencyMs: 200,
  uptime: 1,
  docsUrl: "",
  glyph: "S",
  category: "major",
};

const LOCAL_MODEL: OsModel = {
  ...MODEL,
  id: "mdl_2",
  name: "qwen-local",
  tier: "local",
  capabilities: ["text"],
};

let previousData: BootData;
let create: ReturnType<typeof vi.fn>;
let checkModel: ReturnType<typeof vi.fn>;

beforeEach(() => {
  previousData = useOsBoot.getState().data;
  useOsBoot.setState({
    data: {
      ...previousData,
      models: [MODEL],
      providers: [PROVIDER],
      defaultProviderId: null,
      defaultModel: null,
    },
  });
  create = vi.fn(async () => ({
    id: "mate_atlas",
    name: "Atlas",
    job: "Work assistant",
    description: "Plans the week",
    engineId: "work",
    status: "ready",
    model: { providerId: "prov_1", modelId: "claude-sonnet-4-5" },
    toolCount: 4,
    avatarHue: 43,
    avatarGlyph: "sun",
    createdAt: new Date(0).toISOString(),
  }));
  checkModel = vi.fn(async () => ({ ok: true, dataLeavesDevice: false }));
  (window as unknown as { selfimpulse: unknown }).selfimpulse = {
    engines: { checkModel },
    teammate: { create },
  };
});

afterEach(() => {
  cleanup();
  delete (window as unknown as { selfimpulse?: unknown }).selfimpulse;
  useOsBoot.setState({ data: previousData });
});

function renderPage() {
  const onCancel = vi.fn();
  const onCreated = vi.fn();
  render(<NewAgentPage onCancel={onCancel} onCreated={onCreated} />);
  return { onCancel, onCreated };
}

/** The preview's painted face markup, re-queried after every repaint. */
function previewFace(): string {
  const preview = screen.getByRole("img", { name: /^Avatar preview for / });
  const face = preview.querySelector("[data-avatar-face]");
  expect(face).toBeTruthy();
  // gradient ids are per mount and per dye, never part of the likeness
  return (face?.innerHTML ?? "").replace(/(id="|url\(#|href="#)[^")]+/g, "$1");
}

function colourGroup(): HTMLElement {
  return screen.getByRole("group", { name: "Colour" });
}

const openPart = (label: string) => {
  fireEvent.click(screen.getByRole("button", { name: "Make your own" }));
  fireEvent.click(screen.getByRole("tab", { name: label }));
  return screen.getByRole("group", { name: label });
};

function unpressedColour(): HTMLElement {
  return within(colourGroup())
    .getAllByRole("button")
    .find((button) => button.getAttribute("aria-pressed") === "false")!;
}

/** The create payload of the one bridge call, after it lands. */
async function submitAndReadPayload(): Promise<Record<string, unknown>> {
  fireEvent.click(screen.getByRole("button", { name: "Create agent" }));
  await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
  return create.mock.calls[0]![0] as Record<string, unknown>;
}

describe("NewAgentPage", () => {
  it("renders the page anatomy: header, live preview, fields, model, engines, action", () => {
    renderPage();
    expect(screen.getByRole("heading", { level: 1, name: "Create an agent" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeTruthy();
    expect(
      screen.getByRole("img", { name: "Avatar preview for Unnamed agent" }),
    ).toBeTruthy();
    expect(screen.getByLabelText(/^Name/)).toBeTruthy();
    expect(screen.getByLabelText("What should this agent help with?")).toBeTruthy();
    expect(screen.getByRole("button", { name: /Model/ })).toBeTruthy();
    expect(screen.getByText("PersonalSpace")).toBeTruthy();
    expect(screen.getByText("WorkSpace")).toBeTruthy();
    expect(screen.getByText(/This choice is one-time/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Create agent" })).toBeTruthy();
  });

  it("reads as the agent-creation page, not a new session", () => {
    renderPage();
    /* the one h1 is agent-specific and names the region */
    const heading = screen.getByRole("heading", { level: 1, name: "Create an agent" });
    expect(heading.id).toBe("new-agent-title");
    expect(screen.getByRole("region", { name: "Create an agent" })).toBeTruthy();
    /* nothing on the page reads as the New session screen */
    expect(screen.queryByRole("heading", { name: /new session/i })).toBeNull();
    expect(screen.queryByLabelText("New session composer")).toBeNull();
  });

  it("grows the face from the name until one is chosen", () => {
    renderPage();
    expect(screen.getByRole("button", { name: "From name" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.queryByRole("group", { name: "Colour" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Ready-made" }));
    expect(screen.getAllByRole("tab")).toHaveLength(CAST.length);
    expect(within(screen.getByRole("group", { name: CAST[0]!.label })).getAllByRole("button")).toHaveLength(CAST[0]!.faces.length);
    const colours = within(colourGroup()).getAllByRole("button");
    expect(colours).toHaveLength(DYE_IDS.length);
    expect(colours.filter((button) => button.getAttribute("aria-pressed") === "true")).toHaveLength(1);

    expect(within(openPart("Shape")).getAllByRole("button")).toHaveLength(BODIES.length);
  });

  it("re-derives the preview from the name on every keystroke", () => {
    renderPage();
    const nameInput = screen.getByLabelText(/^Name/);

    fireEvent.change(nameInput, { target: { value: "Atlas" } });
    const atlas = previewFace();

    fireEvent.change(nameInput, { target: { value: "Atlasa" } });
    const oneLetterMore = previewFace();
    expect(oneLetterMore).not.toBe(atlas);

    // deterministic: the same name grows the same face again
    fireEvent.change(nameInput, { target: { value: "Atlas" } });
    expect(previewFace()).toBe(atlas);

    // normalized: casing and outer space never fork one name into two faces
    fireEvent.change(nameInput, { target: { value: "  atlas  " } });
    expect(previewFace()).toBe(atlas);
  });

  it("names the preview after the agent and autofocuses the labelled name field", () => {
    renderPage();
    const nameInput = screen.getByLabelText(/^Name/);
    expect(document.activeElement).toBe(nameInput);
    fireEvent.change(nameInput, { target: { value: "Atlas" } });
    expect(screen.getByRole("img", { name: "Avatar preview for Atlas" })).toBeTruthy();
  });

  it("keeps the preview name in step with the field, including the empty placeholder", () => {
    renderPage();
    expect(screen.getByRole("img", { name: "Avatar preview for Unnamed agent" })).toBeTruthy();
    fireEvent.change(screen.getByLabelText(/^Name/), { target: { value: "Atlas" } });
    expect(screen.getByRole("img", { name: "Avatar preview for Atlas" })).toBeTruthy();
    fireEvent.change(screen.getByLabelText(/^Name/), { target: { value: "  " } });
    expect(screen.getByRole("img", { name: "Avatar preview for Unnamed agent" })).toBeTruthy();
  });

  it("renders the real model picker behind the model row and keeps the pick", async () => {
    renderPage();
    fireEvent.click(screen.getByRole("button", { name: /Model/ }));
    fireEvent.click(
      await screen.findByRole("button", { name: /^claude-sonnet-4-5, Studio/ }),
    );
    await waitFor(() =>
      expect(screen.getByRole("button", { name: /Model/ }).textContent).toContain(
        "claude-sonnet-4-5",
      ),
    );
  });

  it("cancels back to the roster", () => {
    const { onCancel } = renderPage();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it("creates through the coworker bridge with the chosen engine and a face that follows the name", async () => {
    const { onCancel, onCreated } = renderPage();

    fireEvent.change(screen.getByLabelText(/^Name/), { target: { value: "Atlas" } });
    fireEvent.change(screen.getByLabelText("What should this agent help with?"), {
      target: { value: "Plans the week" },
    });
    fireEvent.click(screen.getAllByRole("radio")[0]!); // Home

    fireEvent.click(screen.getByRole("button", { name: "Create agent" }));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    expect(create).toHaveBeenCalledWith({
      name: "Atlas",
      job: "PersonalSpace assistant",
      description: "Plans the week",
      engineId: "personal",
      avatarFace: writeFace(faceForName("Atlas"), true),
      avatarHue: DYES[faceForName("Atlas").dye].hue,
    });
    // a stored agent's face still flows through the normalized view untouched
    expect(onCreated).toHaveBeenCalledWith(
      expect.objectContaining({ id: "mate_atlas", avatarGlyph: "sun" }),
    );
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it("stores a ready-made face exactly as it was shown", async () => {
    renderPage();
    fireEvent.change(screen.getByLabelText(/^Name/), { target: { value: "Atlas" } });
    fireEvent.click(screen.getAllByRole("radio")[0]!);
    fireEvent.click(screen.getByRole("button", { name: "Ready-made" }));
    const pick = CAST[0]!.faces[3]!;
    fireEvent.click(screen.getByRole("button", { name: `Face: ${pick.name}` }));
    expect((await submitAndReadPayload()).avatarFace).toBe(pick.id);
  });

  it("changes one part and leaves the others alone", async () => {
    renderPage();
    fireEvent.change(screen.getByLabelText(/^Name/), { target: { value: "Atlas" } });
    fireEvent.click(screen.getAllByRole("radio")[0]!);
    const before = faceForName("Atlas");
    const cell = within(openPart("Shape")).getAllByRole("button").find((button) => button.getAttribute("aria-pressed") === "false")!;
    fireEvent.click(cell);
    const stored = readFace((await submitAndReadPayload()).avatarFace as string)!;
    expect(stored.body).not.toBe(before.body);
    expect({ ...stored, body: before.body }).toEqual(before);
  });

  it("goes back to the name with From name", () => {
    renderPage();
    fireEvent.change(screen.getByLabelText(/^Name/), { target: { value: "Atlas" } });
    const grown = previewFace();
    fireEvent.click(screen.getByRole("button", { name: "Ready-made" }));
    fireEvent.click(unpressedColour());
    expect(previewFace()).not.toBe(grown);
    fireEvent.click(screen.getByRole("button", { name: "From name" }));
    expect(previewFace()).toBe(grown);
  });

  it("leaves a chosen face alone when the name changes", () => {
    renderPage();
    fireEvent.click(screen.getByRole("button", { name: "Ready-made" }));
    fireEvent.click(unpressedColour());
    const chosen = previewFace();
    fireEvent.change(screen.getByLabelText(/^Name/), { target: { value: "Atlas" } });
    expect(previewFace()).toBe(chosen);
  });

  it("moves focus between swatches with the arrow keys", () => {
    renderPage();
    fireEvent.click(screen.getByRole("button", { name: "Ready-made" }));
    const swatches = within(colourGroup()).getAllByRole("button");
    swatches[0]!.focus();
    fireEvent.keyDown(swatches[0]!, { key: "ArrowRight" });
    expect(document.activeElement).toBe(swatches[1]);
    fireEvent.keyDown(swatches[1]!, { key: "ArrowLeft" });
    expect(document.activeElement).toBe(swatches[0]);
    fireEvent.keyDown(swatches[0]!, { key: "End" });
    expect(document.activeElement).toBe(swatches[swatches.length - 1]);
    fireEvent.keyDown(swatches[swatches.length - 1]!, { key: "Home" });
    expect(document.activeElement).toBe(swatches[0]);
  });

  it("keeps Create disabled until a name and an engine exist", () => {
    renderPage();
    const createButton = screen.getByRole("button", { name: "Create agent" }) as HTMLButtonElement;
    expect(createButton.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText(/^Name/), { target: { value: "Atlas" } });
    expect(createButton.disabled).toBe(true);
    fireEvent.click(screen.getAllByRole("radio")[0]!);
    expect(createButton.disabled).toBe(false);
  });

  it("says the bridge is unavailable instead of faking a creation", async () => {
    (window as unknown as { selfimpulse: unknown }).selfimpulse = {
      engines: { checkModel },
    };
    const { onCreated } = renderPage();
    fireEvent.change(screen.getByLabelText(/^Name/), { target: { value: "Atlas" } });
    fireEvent.click(screen.getAllByRole("radio")[0]!);
    fireEvent.click(screen.getByRole("button", { name: "Create agent" }));
    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toContain(
        "The coworker bridge is unavailable",
      ),
    );
    expect(onCreated).not.toHaveBeenCalled();
  });

  it("validates the name inline once the field has been left empty", () => {
    renderPage();
    const nameInput = screen.getByLabelText(/^Name/);
    fireEvent.change(nameInput, { target: { value: "Atlas" } });
    fireEvent.change(nameInput, { target: { value: "" } });
    fireEvent.blur(nameInput);
    expect(screen.getByText("A name is required.")).toBeTruthy();
    expect(nameInput.getAttribute("aria-invalid")).toBe("true");
    fireEvent.change(nameInput, { target: { value: "Atlas" } });
    expect(screen.queryByText("A name is required.")).toBeNull();
  });

  it("offers real quick picks and applies one to the draft", () => {
    useOsBoot.setState({
      data: { ...useOsBoot.getState().data, models: [MODEL, LOCAL_MODEL] },
    });
    renderPage();
    const chip = screen.getByRole("button", { name: "Use qwen-local (Free)" });
    fireEvent.click(chip);
    expect(chip.getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole("button", { name: /Model/ }).textContent).toContain("qwen-local");
  });

  it("commits the engine choice through the native radio group", () => {
    renderPage();
    fireEvent.change(screen.getByLabelText(/^Name/), { target: { value: "Atlas" } });
    const radios = screen.getAllByRole("radio") as HTMLInputElement[];
    expect(radios.every((radio) => !radio.checked)).toBe(true);
    fireEvent.click(radios[0]!);
    expect(radios[0]!.checked).toBe(true);
    expect((screen.getByRole("button", { name: "Create agent" }) as HTMLButtonElement).disabled).toBe(
      false,
    );
    fireEvent.click(radios[1]!);
    expect(radios[1]!.checked).toBe(true);
    expect(radios[0]!.checked).toBe(false);
  });

  it("expands the chosen engine's own bullets", () => {
    renderPage();
    expect(screen.queryByText(engineSummary("personal").newCoworkerCard.bullets[0]!)).toBeNull();
    fireEvent.click(screen.getAllByRole("radio")[0]!);
    expect(
      screen.getByText(engineSummary("personal").newCoworkerCard.bullets[0]!),
    ).toBeTruthy();
  });

  it("cancels on Escape, but never steals Escape from a text field", () => {
    const { onCancel } = renderPage();
    const nameInput = screen.getByLabelText(/^Name/);
    fireEvent.keyDown(nameInput, { key: "Escape" });
    expect(onCancel).not.toHaveBeenCalled();
    fireEvent.keyDown(screen.getByRole("button", { name: "Cancel" }), { key: "Escape" });
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it("guards the single create call while the model check is in flight", async () => {
    const pending: Array<(value: { ok: true; dataLeavesDevice: boolean }) => void> = [];
    checkModel = vi.fn(
      () =>
        new Promise<{ ok: true; dataLeavesDevice: boolean }>((resolve) => {
          pending.push(resolve);
        }),
    );
    (window as unknown as { selfimpulse: unknown }).selfimpulse = {
      engines: { checkModel },
      teammate: { create },
    };
    renderPage();

    fireEvent.click(screen.getByRole("button", { name: /Model/ }));
    /* the chosen model can appear twice (recent shelf + provider group) */
    const modelRows = await screen.findAllByRole("button", {
      name: /^claude-sonnet-4-5, Studio/,
    });
    fireEvent.click(modelRows[0]!);
    fireEvent.change(screen.getByLabelText(/^Name/), { target: { value: "Atlas" } });
    fireEvent.click(screen.getAllByRole("radio")[0]!);

    const createButton = screen.getByRole("button", { name: "Create agent" });
    fireEvent.click(createButton);
    fireEvent.click(createButton);
    expect(create).not.toHaveBeenCalled();
    /* the form disables itself while the submit runs (fieldset inheritance,
       which the input's own `disabled` property does not reflect) */
    expect(screen.getByLabelText(/^Name/).closest("fieldset")?.hasAttribute("disabled")).toBe(
      true,
    );

    await act(async () => {
      for (const resolve of pending) resolve({ ok: true, dataLeavesDevice: false });
    });
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
  });
});

describe("modelQuickPicks", () => {
  it("leads with the workspace default, then free and reasoning models, capped at three", () => {
    const provider = { ...PROVIDER, defaultBaseUrl: "http://127.0.0.1:8080" };
    const picks = modelQuickPicks([MODEL, LOCAL_MODEL], MODEL, [provider]);
    expect(picks.map((pick) => pick.reason)).toEqual(["Workspace default", "Free"]);
    expect(picks[0]!.model.id).toBe(MODEL.id);

    const many = modelQuickPicks(
      [
        { ...MODEL, id: "a" },
        { ...MODEL, id: "b", capabilities: ["reasoning"] },
        { ...MODEL, id: "c", capabilities: ["reasoning"] },
        { ...MODEL, id: "d", capabilities: ["reasoning"] },
      ],
      undefined,
      [],
    );
    expect(many).toHaveLength(3);
    expect(new Set(many.map((pick) => pick.model.id)).size).toBe(3);
  });

  it("offers nothing when the catalog has no default and nothing free or reasoning", () => {
    expect(modelQuickPicks([], undefined, [])).toEqual([]);
    expect(
      modelQuickPicks([{ ...MODEL, capabilities: ["text"] }], undefined, [PROVIDER]),
    ).toEqual([]);
  });
});
