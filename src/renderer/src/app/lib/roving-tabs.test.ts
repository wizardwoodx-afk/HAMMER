import { describe, expect, it } from "vitest";
import { rovingTabKeyDown } from "./roving-tabs";

function makeTablist(labels: string[], disabled: number[] = []): HTMLDivElement {
  const list = document.createElement("div");
  list.setAttribute("role", "tablist");
  labels.forEach((label, i) => {
    const tab = document.createElement("button");
    tab.setAttribute("role", "tab");
    tab.textContent = label;
    tab.tabIndex = i === 0 ? 0 : -1;
    if (disabled.includes(i)) tab.disabled = true;
    tab.addEventListener("click", () => {
      for (const t of Array.from(list.querySelectorAll('[role="tab"]'))) {
        (t as HTMLElement).tabIndex = t === tab ? 0 : -1;
      }
    });
    list.appendChild(tab);
  });
  document.body.appendChild(list);
  return list;
}

function press(el: HTMLElement, key: string): void {
  el.dispatchEvent(
    new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })
  );
}

describe("rovingTabKeyDown", () => {
  it("moves to the next and previous tab with the arrows, wrapping", () => {
    const list = makeTablist(["one", "two", "three"]);
    const tabs = Array.from(list.querySelectorAll<HTMLElement>('[role="tab"]'));
    const onKeyDown = (e: KeyboardEvent) => rovingTabKeyDown(e as unknown as React.KeyboardEvent<HTMLElement>);
    for (const t of tabs) t.addEventListener("keydown", onKeyDown);

    press(tabs[0]!, "ArrowRight");
    expect(document.activeElement).toBe(tabs[1]);
    press(tabs[1]!, "ArrowRight");
    expect(document.activeElement).toBe(tabs[2]);
    press(tabs[2]!, "ArrowRight");
    expect(document.activeElement).toBe(tabs[0]);
    press(tabs[0]!, "ArrowLeft");
    expect(document.activeElement).toBe(tabs[2]);
  });

  it("supports vertical arrows, Home and End", () => {
    const list = makeTablist(["one", "two", "three"]);
    const tabs = Array.from(list.querySelectorAll<HTMLElement>('[role="tab"]'));
    for (const t of tabs) t.addEventListener("keydown", (e) => rovingTabKeyDown(e as unknown as React.KeyboardEvent<HTMLElement>));

    press(tabs[1]!, "ArrowDown");
    expect(document.activeElement).toBe(tabs[2]);
    press(tabs[2]!, "Home");
    expect(document.activeElement).toBe(tabs[0]);
    press(tabs[0]!, "End");
    expect(document.activeElement).toBe(tabs[2]);
  });

  it("skips disabled tabs", () => {
    const list = makeTablist(["one", "two", "three"], [1]);
    const tabs = Array.from(list.querySelectorAll<HTMLElement>('[role="tab"]'));
    for (const t of tabs) t.addEventListener("keydown", (e) => rovingTabKeyDown(e as unknown as React.KeyboardEvent<HTMLElement>));

    press(tabs[0]!, "ArrowRight");
    expect(document.activeElement).toBe(tabs[2]);
  });

  it("activates the tab it moves to", () => {
    const list = makeTablist(["one", "two"]);
    const tabs = Array.from(list.querySelectorAll<HTMLElement>('[role="tab"]'));
    for (const t of tabs) t.addEventListener("keydown", (e) => rovingTabKeyDown(e as unknown as React.KeyboardEvent<HTMLElement>));

    press(tabs[0]!, "ArrowRight");
    expect(tabs[0]!.tabIndex).toBe(-1);
    expect(tabs[1]!.tabIndex).toBe(0);
  });

  it("ignores other keys", () => {
    const list = makeTablist(["one", "two"]);
    const tabs = Array.from(list.querySelectorAll<HTMLElement>('[role="tab"]'));
    for (const t of tabs) t.addEventListener("keydown", (e) => rovingTabKeyDown(e as unknown as React.KeyboardEvent<HTMLElement>));
    tabs[0]!.focus();
    press(tabs[0]!, "Enter");
    expect(document.activeElement).toBe(tabs[0]);
  });
});
