import { describe, expect, it } from "vitest";
import {
  chosenSites,
  historySummaryLine,
  importableProfiles,
  signInSummaryLines,
  signInUnavailableLine,
  splitSitesInput,
  type DetectedBrowserInfo,
} from "./import-model";

const browsers: DetectedBrowserInfo[] = [
  {
    id: "edge",
    label: "Microsoft Edge",
    profiles: [
      { dir: "Default", label: "Default", bookmarks: true, history: true, signins: true },
      { dir: "Profile 1", label: "Work", bookmarks: false, history: false },
    ],
  },
  {
    id: "chrome",
    label: "Google Chrome",
    profiles: [{ dir: "Default", label: "Person 1", bookmarks: true, history: true }],
  },
  {
    id: "other",
    label: "Something else",
    profiles: [{ dir: "Default", label: "Default", bookmarks: true, history: true }],
  },
];

describe("importableProfiles", () => {
  it("keeps only wired browsers and profiles with something to bring over", () => {
    const profiles = importableProfiles(browsers);
    expect(profiles.map((p) => p.key)).toEqual([
      "edge:Default",
      "chrome:Default",
    ]);
    expect(profiles[0]).toMatchObject({
      browserId: "edge",
      profileDir: "Default",
      browserLabel: "Microsoft Edge",
      profileLabel: "Default",
      history: true,
      signins: true,
    });
    expect(profiles[1].signins).toBe(false);
  });

  it("handles an empty detection", () => {
    expect(importableProfiles([])).toEqual([]);
  });

  it("carries the reason when sign-ins exist but cannot be read", () => {
    const profiles = importableProfiles([
      {
        id: "edge",
        label: "Microsoft Edge",
        profiles: [
          {
            dir: "Default",
            label: "Default",
            bookmarks: false,
            history: true,
            signinsReason: "app-bound",
          },
        ],
      },
    ]);
    expect(profiles).toEqual([
      {
        key: "edge:Default",
        browserId: "edge",
        profileDir: "Default",
        browserLabel: "Microsoft Edge",
        profileLabel: "Default",
        history: true,
        signins: false,
        signinsReason: "app-bound",
      },
    ]);
  });
});

describe("signInUnavailableLine", () => {
  it("names each blocking reason in one plain sentence", () => {
    expect(signInUnavailableLine("app-bound")).toMatch(/encrypt sign-ins/);
    expect(signInUnavailableLine("locked", "Microsoft Edge")).toMatch(/Close Microsoft Edge/);
    expect(signInUnavailableLine("key-unseal-failed")).toMatch(/could not unseal/);
    expect(signInUnavailableLine("zero-decryptable")).toMatch(/could not be decrypted/);
    expect(signInUnavailableLine("query-failed")).toMatch(/could not be read/);
    expect(signInUnavailableLine("no-signins-file")).toMatch(/no saved sign-ins/);
  });
});

describe("splitSitesInput", () => {
  it("splits on commas, spaces and semicolons, lowercased and deduped", () => {
    expect(splitSitesInput("GitHub.com, bank.example; github.com\nnews.example")).toEqual([
      "github.com",
      "bank.example",
      "news.example",
    ]);
    expect(splitSitesInput("  ")).toEqual([]);
  });
});

describe("chosenSites", () => {
  it("merges checkbox picks with typed extras", () => {
    expect(chosenSites(new Set(["a.example"]), "b.example, a.example")).toEqual([
      "a.example",
      "b.example",
    ]);
    expect(chosenSites(new Set(), "")).toEqual([]);
  });
});

describe("signInSummaryLines", () => {
  it("never claims success when the OS key could not be opened", () => {
    const lines = signInSummaryLines({
      imported: 0,
      failed: 0,
      skipped: 4,
      hosts: [],
      keyAvailable: false,
    });
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/not imported/);
    expect(lines.join(" ")).not.toMatch(/Imported/);
  });

  it("reports counts, leftovers and failures honestly", () => {
    const lines = signInSummaryLines({
      imported: 12,
      failed: 1,
      skipped: 3,
      hosts: ["a.example", "b.example"],
      keyAvailable: true,
    });
    expect(lines[0]).toBe("Imported 12 sign-ins across 2 sites.");
    expect(lines[1]).toMatch(/3 saved cookies/);
    expect(lines[2]).toMatch(/1 sign-in could not be saved/);
  });

  it("says plainly when nothing was imported", () => {
    expect(
      signInSummaryLines({ imported: 0, failed: 0, skipped: 0, hosts: [], keyAvailable: true }),
    ).toEqual(["No saved sign-ins were imported."]);
  });
});

describe("historySummaryLine", () => {
  it("counts added rows and names the no-op case", () => {
    expect(historySummaryLine(5)).toBe("Imported 5 history entries.");
    expect(historySummaryLine(1)).toBe("Imported 1 history entry.");
    expect(historySummaryLine(0)).toMatch(/No new history entries/);
  });
});
