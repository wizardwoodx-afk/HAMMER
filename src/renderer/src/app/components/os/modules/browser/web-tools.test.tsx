import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { BrowserWebTools } from "./web-tools";

type WindowWithBridge = { selfimpulse?: unknown };

const readerStatus = {
  label: "Search browser",
  installed: true,
  detail: "Browser build found.",
  install: "npx camoufox-js fetch",
  location: "/opt/search",
};

const docsStatus = {
  hasApiKey: false,
  apiUrl: "https://api.example.test/v1",
  activeEngine: "builtin_offline_engine",
};

afterEach(() => {
  cleanup();
  delete (window as unknown as WindowWithBridge).selfimpulse;
});

describe("BrowserWebTools", () => {
  it("searches, reads a page as text, and opens a result in the browser", async () => {
    const showBrowser = vi.fn(async () => undefined);
    const searchBrowserSearch = vi.fn(async () => [
      { title: "Example doc", url: "https://example.com/a", snippet: "A snippet", engine: "duckduckgo" },
    ]);
    const searchBrowserRead = vi.fn(async () => ({
      url: "https://example.com/a",
      title: "Example doc",
      text: "The readable body of the page.",
    }));
    const onOpenUrl = vi.fn();
    (window as unknown as WindowWithBridge).selfimpulse = {
      showBrowser,
      searchBrowserStatus: vi.fn(async () => readerStatus),
      anydocsStatus: vi.fn(async () => docsStatus),
      searchBrowserSearch,
      searchBrowserRead,
    };

    render(<BrowserWebTools taskId="task-1" onOpenUrl={onOpenUrl} />);

    expect(await screen.findByText("Search browser is installed and ready.")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Search the web with the anonymous browser"), {
      target: { value: "example docs" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Search" }));

    expect(await screen.findByText("Example doc")).toBeTruthy();
    expect(searchBrowserSearch).toHaveBeenCalledWith("example docs", 8);

    fireEvent.click(screen.getByRole("button", { name: /Read as text/i }));
    expect(await screen.findByText("The readable body of the page.")).toBeTruthy();
    expect(searchBrowserRead).toHaveBeenCalledWith("https://example.com/a");

    const searchResultOpen = screen.getAllByRole("button", { name: /Open in browser/i })[0]!;
    fireEvent.click(searchResultOpen);
    await waitFor(() => expect(onOpenUrl).toHaveBeenCalledWith("https://example.com/a"));
    expect(showBrowser).toHaveBeenCalledWith("task-1", "task-1");
  });

  it("saves, maps and crawls docs, and stores the write-only API key", async () => {
    const anydocsScrape = vi.fn(async () => ({
      url: "https://docs.example.com",
      title: "Docs home",
      markdown: "# Docs home\n\nWelcome.",
      source: "builtin_offline_engine",
    }));
    const anydocsMap = vi.fn(async () => ({
      url: "https://docs.example.com",
      links: ["https://docs.example.com/guide", "https://docs.example.com/api"],
      total: 2,
    }));
    const anydocsCrawl = vi.fn(async () => ({
      baseUrl: "https://docs.example.com",
      totalCrawled: 1,
      pages: [{ url: "https://docs.example.com/guide", title: "Guide", markdown: "# Guide" }],
      durationMs: 1200,
    }));
    const anydocsSetApiKey = vi.fn(async () => ({ hasApiKey: true }));
    (window as unknown as WindowWithBridge).selfimpulse = {
      searchBrowserStatus: vi.fn(async () => readerStatus),
      anydocsStatus: vi.fn(async () => docsStatus),
      anydocsScrape,
      anydocsMap,
      anydocsCrawl,
      anydocsSetApiKey,
    };

    render(<BrowserWebTools taskId="task-1" onOpenUrl={vi.fn()} />);
    fireEvent.click(screen.getByRole("tab", { name: "Docs" }));

    expect(await screen.findByText("Using the built-in offline engine.")).toBeTruthy();

    fireEvent.change(screen.getByLabelText("Documentation address"), {
      target: { value: "https://docs.example.com" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save page as markdown" }));
    expect(await screen.findByText(/Welcome\./)).toBeTruthy();
    expect(anydocsScrape).toHaveBeenCalledWith({
      url: "https://docs.example.com",
      onlyMainContent: true,
    });

    fireEvent.click(screen.getByRole("button", { name: "List links" }));
    expect(await screen.findByText("2 links found")).toBeTruthy();
    expect(anydocsMap).toHaveBeenCalledWith("https://docs.example.com");

    fireEvent.click(screen.getByRole("button", { name: "Crawl pages" }));
    expect(await screen.findByText(/Read 1 page from docs\.example\.com/)).toBeTruthy();
    expect(anydocsCrawl).toHaveBeenCalledWith({ url: "https://docs.example.com", limit: 5 });

    fireEvent.change(screen.getByLabelText("Docs engine API key"), {
      target: { value: "sk-test-key" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save key" }));
    expect(await screen.findByText(/Key saved to the OS vault/)).toBeTruthy();
    expect(anydocsSetApiKey).toHaveBeenCalledWith("sk-test-key");
  });

  it("shows honest errors when an engine call fails", async () => {
    (window as unknown as WindowWithBridge).selfimpulse = {
      searchBrowserStatus: vi.fn(async () => readerStatus),
      anydocsStatus: vi.fn(async () => docsStatus),
      searchBrowserRead: vi.fn(async () => {
        throw new Error("The search browser read no results.");
      }),
      anydocsScrape: vi.fn(async () => {
        throw new Error("That page refused the crawler.");
      }),
    };

    render(<BrowserWebTools taskId="task-1" onOpenUrl={vi.fn()} />);
    expect(await screen.findByText("Search browser is installed and ready.")).toBeTruthy();

    fireEvent.change(screen.getByLabelText("Address to read as text"), {
      target: { value: "https://example.com/blocked" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Read page" }));
    expect(await screen.findByRole("alert")).toHaveProperty(
      "textContent",
      "The search browser read no results.",
    );

    fireEvent.click(screen.getByRole("tab", { name: "Docs" }));
    fireEvent.change(screen.getByLabelText("Documentation address"), {
      target: { value: "https://docs.example.com" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save page as markdown" }));
    expect(await screen.findByRole("alert")).toHaveProperty(
      "textContent",
      "That page refused the crawler.",
    );
  });

  it("says so when the bridge is missing instead of faking results", async () => {
    render(<BrowserWebTools taskId="task-1" onOpenUrl={vi.fn()} />);
    expect(await screen.findByText("This build does not expose the reader engine.")).toBeTruthy();

    fireEvent.click(screen.getByRole("tab", { name: "Docs" }));
    expect(await screen.findByText("This build does not expose the docs engine.")).toBeTruthy();
  });
});
