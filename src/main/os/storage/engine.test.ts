/**
 * VaultSpaceStore tests — the storage engine's contract table:
 * put/get roundtrips, query semantics (where/orderBy/limit/offset), update
 * read-modify-write, soft vs hard delete, THE WALL (space-stamped rows refuse
 * cross-space pools on put AND get), at-rest encryption (raw vault file holds
 * no canary), reopen with the same secret vs a different secret, export/
 * destroy, driver equivalence (file vs memory), migration versioning and
 * forward compatibility. Temp roots under `.data/os-test-*` are wiped in
 * afterAll; file drivers use atomic writes, so nothing leaks between tests.
 */

import { afterAll, describe, expect, it } from "vitest";
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { newId } from "@/main/os/kernel/ids";
import { OsError, WallViolationError } from "@/main/os/kernel/errors";
import type { Space } from "@/main/os/kernel/space";
import type { MemoryType } from "@/main/os/schemas/shared";
import { keyringFor } from "@/main/os/wall/keys";
import {
  FILE_STORAGE_DRIVER,
  STORE_ENVELOPE_VERSION,
  VAULT_FILE_NAME,
  closeAll,
  migrate,
  openStore,
  testStore,
} from "@/main/os/storage";

/* ------------------------------------------------------------------ */
/* Fixtures                                                            */
/* ------------------------------------------------------------------ */

/** Distinct first-4 chars so the keyring cache never conflates secrets. */
const SECRET_A = "alpha-file-root-secret"; // home pool, file driver
const SECRET_B = "bravo-file-root-secret"; // wrong secret for the A pool
const SECRET_M = "memory-driver-root-secret"; // desk pool, memory driver
const SECRET_M2 = "zulu-driver-root-secret"; // wrong secret for the M pool

/** A space-stamped row shape with soft-delete support. */
interface TestMemory {
  id: string;
  userId: string;
  space: Space;
  type: MemoryType;
  contentEnc: string;
  summary: string;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
}

/** A row WITHOUT deletedAt (no soft-delete support) and WITHOUT a stamp. */
interface PlainNote {
  id: string;
  note: string;
  createdAt: string;
}

/** Conversation-shaped row for multi-table persistence checks. */
interface TestConversation {
  id: string;
  userId: string;
  space: Space;
  title: string;
  mode: "chat" | "off_record";
  createdAt: string;
  updatedAt: string;
  lastMessagePreview: string | null;
}

function mem(i: number, over: Partial<TestMemory> = {}): TestMemory {
  const iso = `2027-01-0${i}T09:00:00.000Z`;
  return {
    id: `mem_${i.toString().padStart(2, "0")}`,
    userId: "usr_test",
    space: "home",
    type: "life_fact",
    contentEnc: "iv.tag.ct-placeholder-envelope",
    summary: `summary ${i}`,
    createdAt: iso,
    updatedAt: iso,
    deletedAt: null,
    ...over,
  };
}

const ROOTS: string[] = [];

/** Fresh temp data root (CONTRACTS.md convention), cleaned in afterAll. */
function newRoot(): string {
  const root = join(process.cwd(), ".data", `os-test-storage-${newId.memoryId()}`);
  ROOTS.push(root);
  return root;
}

const vaultPath = (root: string, space: Space): string => join(root, space, VAULT_FILE_NAME);

/** Hand-craft a sealed vault file on disk (forging corruption / migrations). */
function forgeVault(root: string, space: Space, payload: unknown, secret: string): string {
  const file = vaultPath(root, space);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, keyringFor(space, secret).seal(JSON.stringify(payload)));
  return file;
}

afterAll(async () => {
  await closeAll();
  for (const root of ROOTS) {
    rmSync(root, { recursive: true, force: true });
  }
});

/* ------------------------------------------------------------------ */
/* File driver — engine semantics                                      */
/* ------------------------------------------------------------------ */

describe("VaultSpaceStore (file driver)", () => {
  it("put/get roundtrip: deep-equal clone, upsert, unknown id → null", async () => {
    const store = await openStore("home", { root: newRoot(), rootSecret: SECRET_A });
    const t = store.table<TestMemory>("memories");
    const row = mem(1);
    await t.put(row);
    const got = (await t.get(row.id)) as TestMemory;
    expect(got).toEqual(row);
    // The returned row is a clone — mutating it must not corrupt the store.
    got.summary = "mutated-in-caller";
    expect((await t.get(row.id))?.summary).toBe("summary 1");
    // put is an upsert: same id replaces the row.
    await t.put({ ...row, summary: "v2" });
    expect((await t.get(row.id))?.summary).toBe("v2");
    expect(await t.count()).toBe(1);
    expect(await t.get("mem_nope")).toBeNull();
  });

  it("find: where (AND equality), orderBy asc/desc, limit + offset after sort, first()", async () => {
    const store = await openStore("home", { root: newRoot(), rootSecret: SECRET_A });
    const t = store.table<TestMemory>("memories");
    await t.put(mem(3, { type: "moment" }));
    await t.put(mem(1));
    await t.put(mem(5, { type: "people" }));
    await t.put(mem(2));
    await t.put(mem(4, { type: "moment" }));

    const facts = await t.find({ where: { type: "life_fact", userId: "usr_test" } });
    expect(facts.map((r) => r.id)).toEqual(["mem_01", "mem_02"]);

    const asc = await t.find({ orderBy: { field: "createdAt", order: "asc" } });
    expect(asc.map((r) => r.id)).toEqual(["mem_01", "mem_02", "mem_03", "mem_04", "mem_05"]);
    const desc = await t.find({ orderBy: { field: "createdAt", order: "desc" } });
    expect(desc.map((r) => r.id)).toEqual(["mem_05", "mem_04", "mem_03", "mem_02", "mem_01"]);

    const page = await t.find({ orderBy: { field: "createdAt", order: "asc" }, limit: 2, offset: 1 });
    expect(page.map((r) => r.id)).toEqual(["mem_02", "mem_03"]);

    expect((await t.first({ type: "moment" }))?.id).toBe("mem_03");
    expect(await t.first({ type: "no_such_type" })).toBeNull();
  });

  it("update: read-modify-write returns the stored row; missing id → null", async () => {
    const store = await openStore("home", { root: newRoot(), rootSecret: SECRET_A });
    const t = store.table<TestMemory>("memories");
    await t.put(mem(1));
    const updated = await t.update("mem_01", (row) => ({
      ...row,
      summary: "changed",
      updatedAt: "2027-02-01T00:00:00.000Z",
    }));
    expect(updated?.summary).toBe("changed");
    expect((await t.get("mem_01"))?.summary).toBe("changed");
    expect(await t.count()).toBe(1);
    expect(await t.update("mem_missing", (row) => row)).toBeNull();
  });

  it("update returning null soft-deletes rows that support deletedAt", async () => {
    const store = await openStore("home", { root: newRoot(), rootSecret: SECRET_A });
    const t = store.table<TestMemory>("memories");
    await t.put(mem(1));
    expect(await t.update("mem_01", () => null)).toBeNull();
    expect(await t.count()).toBe(0);
    expect(await t.all()).toEqual([]);
    // The tombstone is persisted: decrypt the export envelope to see it.
    const raw = keyringFor("home", SECRET_A).open(await store.exportEnvelope());
    const parsed = JSON.parse(raw) as { tables: { memories: TestMemory[] } };
    const tomb = parsed.tables.memories.find((r) => r.id === "mem_01");
    expect(tomb?.deletedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });

  it("update returning null hard-deletes rows without a deletedAt field", async () => {
    const store = await openStore("home", { root: newRoot(), rootSecret: SECRET_A });
    const t = store.table<PlainNote>("messages");
    await t.put({ id: "msg_1", note: "plain", createdAt: "2027-01-01T00:00:00.000Z" });
    expect(await t.update("msg_1", () => null)).toBeNull();
    expect(await t.get("msg_1")).toBeNull();
    const raw = keyringFor("home", SECRET_A).open(await store.exportEnvelope());
    const parsed = JSON.parse(raw) as { tables: Record<string, unknown[]> };
    expect(parsed.tables.messages).toEqual([]);
  });

  it("soft delete: sets deletedAt and hides the row from find/all/count/get", async () => {
    const store = await openStore("home", { root: newRoot(), rootSecret: SECRET_A });
    const t = store.table<TestMemory>("memories");
    await t.put(mem(1));
    await t.put(mem(2));
    await t.put(mem(3));
    expect(await t.delete("mem_02", { soft: true, deletedAt: "2027-02-01T00:00:00.000Z" })).toBe(true);
    expect(await t.count()).toBe(2);
    expect(await t.count({ type: "life_fact" })).toBe(2);
    expect((await t.find({})).map((r) => r.id)).toEqual(["mem_01", "mem_03"]);
    expect(await t.get("mem_02")).toBeNull();
    expect((await t.all()).map((r) => r.id)).toEqual(["mem_01", "mem_03"]);
    // Hard-deleting the tombstone removes it for good; a repeat reports false.
    expect(await t.delete("mem_02")).toBe(true);
    expect(await t.delete("mem_02")).toBe(false);
  });

  it("hard delete: removes the row and reports false when already gone", async () => {
    const store = await openStore("home", { root: newRoot(), rootSecret: SECRET_A });
    const t = store.table<TestMemory>("memories");
    await t.put(mem(1));
    await t.put(mem(2));
    expect(await t.delete("mem_01")).toBe(true);
    expect(await t.get("mem_01")).toBeNull();
    expect(await t.count()).toBe(1);
    expect(await t.delete("mem_01")).toBe(false);
  });

  it("THE WALL: putting a desk-stamped row into a home store throws WallViolationError", async () => {
    const store = await openStore("home", { root: newRoot(), rootSecret: SECRET_A });
    const t = store.table<TestMemory>("memories");
    const deskRow = mem(1, { space: "desk" });
    let caught: unknown;
    try {
      await t.put(deskRow);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(WallViolationError);
    expect((caught as WallViolationError).code).toBe("wall_violation");
    expect((caught as WallViolationError).from).toBe("home");
    expect((caught as WallViolationError).attempted).toBe("desk");
    expect(await t.count()).toBe(0);
  });

  it("THE WALL: get() of a forged mismatched-stamp row also throws", async () => {
    const root = newRoot();
    const evil = mem(9, { space: "desk", summary: "evil" });
    forgeVault(
      root,
      "home",
      { version: 1, savedAt: "2027-01-01T00:00:00.000Z", tables: { memories: [evil] } },
      SECRET_A
    );
    const store = await openStore("home", { root, rootSecret: SECRET_A });
    const t = store.table<TestMemory>("memories");
    let caught: unknown;
    try {
      await t.get(evil.id);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(WallViolationError);
    expect((caught as WallViolationError).code).toBe("wall_violation");
  });

  it("put refuses rows without a non-empty string id (schema_invalid)", async () => {
    const store = await openStore("home", { root: newRoot(), rootSecret: SECRET_A });
    const t = store.table<TestMemory>("memories");
    await expect(t.put({ ...mem(1), id: "" })).rejects.toMatchObject({ code: "schema_invalid" });
    await expect(t.put(null as unknown as TestMemory)).rejects.toMatchObject({
      code: "schema_invalid",
    });
    expect(await t.count()).toBe(0);
  });

  it("AT-REST ENCRYPTION: raw vault file holds no canary, only envelope bytes", async () => {
    const root = newRoot();
    const store = await openStore("home", { root, rootSecret: SECRET_A });
    const t = store.table<TestMemory>("memories");
    await t.put(mem(1, { summary: "SECRET-CANARY-STRING", contentEnc: "SECRET-CANARY-STRING" }));
    await store.flush();
    const raw = readFileSync(vaultPath(root, "home"), "utf8");
    expect(raw).not.toContain("SECRET-CANARY-STRING");
    expect(raw).not.toContain("summary");
    expect(raw).not.toContain("mem_01");
    // Sealed envelope shape only: three base64 segments joined by dots.
    expect(raw).toMatch(/^[A-Za-z0-9+/=]+\.[A-Za-z0-9+/=]+\.[A-Za-z0-9+/=]+$/);
    expect(raw.length).toBeGreaterThan(100);
  });

  it("REOPEN: a new instance on the same root + secret sees the rows", async () => {
    const root = newRoot();
    const first = await openStore("home", { root, rootSecret: SECRET_A });
    await first.table<TestMemory>("memories").put(mem(1));
    await first.table<TestMemory>("memories").put(mem(2, { type: "people" }));
    await first.flush();
    const second = await openStore("home", { root, rootSecret: SECRET_A });
    const t = second.table<TestMemory>("memories");
    expect((await t.get("mem_01"))?.summary).toBe("summary 1");
    expect(await t.count({ type: "people" })).toBe(1);
    expect((await t.find({ orderBy: { field: "createdAt", order: "asc" } })).map((r) => r.id)).toEqual([
      "mem_01",
      "mem_02",
    ]);
  });

  it("REOPEN: a different rootSecret cannot open the vault (crypto_failure)", async () => {
    const root = newRoot();
    const store = await openStore("home", { root, rootSecret: SECRET_A });
    await store.table<TestMemory>("memories").put(mem(1));
    let caught: unknown;
    try {
      await openStore("home", { root, rootSecret: SECRET_B });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(OsError);
    expect((caught as OsError).code).toBe("crypto_failure");
  });

  it("exportEnvelope/destroy: sealed export decrypts to the full db; destroy wipes it", async () => {
    const root = newRoot();
    const store = await openStore("home", { root, rootSecret: SECRET_A });
    const t = store.table<TestMemory>("memories");
    await t.put(mem(1));
    const envelope = await store.exportEnvelope();
    const decrypted = JSON.parse(keyringFor("home", SECRET_A).open(envelope)) as {
      version: number;
      tables: { memories: TestMemory[] };
    };
    expect(decrypted.version).toBe(STORE_ENVELOPE_VERSION);
    expect(decrypted.tables.memories.map((r) => r.id)).toEqual(["mem_01"]);
    await store.destroy();
    expect(existsSync(vaultPath(root, "home"))).toBe(false);
    expect(await t.count()).toBe(0);
    expect(await store.stats()).toEqual([]);
  });

  it("stats: rows, bytesOnDisk matching the fs size, lastWriteAt", async () => {
    const root = newRoot();
    const store = await openStore("home", { root, rootSecret: SECRET_A });
    const t = store.table<TestMemory>("memories");
    await t.put(mem(1));
    await t.put(mem(2));
    const s = await t.stats();
    expect(s.table).toBe("memories");
    expect(s.rows).toBe(2);
    expect(s.bytesOnDisk).toBe(statSync(vaultPath(root, "home")).size);
    expect(s.bytesOnDisk).toBeGreaterThan(0);
    expect(s.lastWriteAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    const all = await store.stats();
    expect(all.map((x) => x.table)).toContain("memories");
  });

  it("closeAll flushes live stores so data survives teardown", async () => {
    const root = newRoot();
    const store = await openStore("home", { root, rootSecret: SECRET_A });
    await store.table<TestMemory>("memories").put(mem(1));
    await closeAll();
    const reopened = await openStore("home", { root, rootSecret: SECRET_A });
    expect((await reopened.table<TestMemory>("memories").get("mem_01"))?.id).toBe("mem_01");
  });

  it("deferred writes: flushIntervalMs batches until flush()", async () => {
    const root = newRoot();
    const store = await FILE_STORAGE_DRIVER.open("home", root, {
      rootSecret: SECRET_A,
      flushIntervalMs: 5_000,
    });
    const t = store.table<TestMemory>("memories");
    await t.put(mem(1));
    // Nothing hit the sink yet — the debounce window is still open.
    expect(existsSync(vaultPath(root, "home"))).toBe(false);
    await t.put(mem(2));
    expect(existsSync(vaultPath(root, "home"))).toBe(false);
    // flush() cancels the timer and lands both rows synchronously.
    await store.flush();
    expect(existsSync(vaultPath(root, "home"))).toBe(true);
    const reopened = await openStore("home", { root, rootSecret: SECRET_A });
    expect(await reopened.table<TestMemory>("memories").count()).toBe(2);
  });

  it("multi-table vault: every table in the space shares one sealed file", async () => {
    const root = newRoot();
    const store = await openStore("home", { root, rootSecret: SECRET_A });
    await store.table<TestMemory>("memories").put(mem(1));
    await store
      .table<TestConversation>("conversations")
      .put({ id: "cnv_1", userId: "usr_test", space: "home", title: "t", mode: "chat", createdAt: "2027-01-01T00:00:00.000Z", updatedAt: "2027-01-01T00:00:00.000Z", lastMessagePreview: null });
    await store.table<PlainNote>("messages").put({ id: "msg_1", note: "hi", createdAt: "2027-01-01T00:00:00.000Z" });
    await store.flush();
    // Exactly one vault file exists for all three tables.
    expect(existsSync(vaultPath(root, "home"))).toBe(true);
    const reopened = await openStore("home", { root, rootSecret: SECRET_A });
    expect((await reopened.table<TestMemory>("memories").get("mem_01"))?.id).toBe("mem_01");
    expect((await reopened.table<TestConversation>("conversations").get("cnv_1"))?.title).toBe("t");
    expect((await reopened.table<PlainNote>("messages").get("msg_1"))?.note).toBe("hi");
    expect((await reopened.stats()).map((s) => s.table).sort()).toEqual([
      "conversations",
      "memories",
      "messages",
    ]);
  });

  it("update can move a row to a new id (full replacement of the old entry)", async () => {
    const store = await openStore("home", { root: newRoot(), rootSecret: SECRET_A });
    const t = store.table<TestMemory>("memories");
    await t.put(mem(1));
    const moved = await t.update("mem_01", (row) => ({ ...row, id: "mem_99" }));
    expect(moved?.id).toBe("mem_99");
    expect(await t.get("mem_01")).toBeNull();
    expect((await t.get("mem_99"))?.id).toBe("mem_99");
    expect(await t.count()).toBe(1);
  });

  it("destroy is real for reopeners: a fresh open on the same root starts empty", async () => {
    const root = newRoot();
    const store = await openStore("home", { root, rootSecret: SECRET_A });
    await store.table<TestMemory>("memories").put(mem(1));
    await store.flush();
    await store.destroy();
    const reopened = await openStore("home", { root, rootSecret: SECRET_A });
    expect(await reopened.table<TestMemory>("memories").count()).toBe(0);
    expect(await reopened.stats()).toEqual([]);
    expect(existsSync(vaultPath(root, "home"))).toBe(false);
  });
});

/* ------------------------------------------------------------------ */
/* Memory driver — identical semantics                                 */
/* ------------------------------------------------------------------ */

describe("memory driver", () => {
  it("behaves identically: roundtrip, find, soft delete, reopen, wrong secret", async () => {
    const root = `.data/os-test-mem-${newId.memoryId()}`;
    const store = await openStore("desk", { root, driver: "memory", rootSecret: SECRET_M });
    const t = store.table<TestMemory>("memories");
    const d1 = mem(1, { space: "desk" });
    const d2 = mem(2, { space: "desk", type: "client" });
    await t.put(d1);
    await t.put(d2);
    expect((await t.get(d1.id))?.summary).toBe("summary 1");
    expect((await t.find({ where: { type: "client" } })).map((r) => r.id)).toEqual([d2.id]);
    expect(await t.delete(d2.id, { soft: true })).toBe(true);
    expect(await t.count()).toBe(1);
    // Reopen with the same space+root+secret sees the sealed bytes.
    const again = await openStore("desk", { root, driver: "memory", rootSecret: SECRET_M });
    expect(await again.table<TestMemory>("memories").count()).toBe(1);
    // A wrong secret on the memory sink still fails with crypto_failure.
    await expect(
      openStore("desk", { root, driver: "memory", rootSecret: SECRET_M2 })
    ).rejects.toMatchObject({ code: "crypto_failure" });
  });

  it("testStore() gives isolated fresh stores per call", async () => {
    const a = await testStore("home");
    await a.table<TestMemory>("memories").put(mem(7));
    const b = await testStore("home");
    expect(await b.table<TestMemory>("memories").count()).toBe(0);
    expect((await a.table<TestMemory>("memories").get("mem_07"))?.id).toBe("mem_07");
  });
});

/* ------------------------------------------------------------------ */
/* Migrations + forward compatibility                                 */
/* ------------------------------------------------------------------ */

describe("migrations", () => {
  it("migrate steps pre-version blobs to v1 and keeps their tables", () => {
    const out = migrate({ tables: { memories: [mem(1)] } });
    expect(out.version).toBe(STORE_ENVELOPE_VERSION);
    expect(out.savedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(out.tables.memories).toEqual([mem(1)]);
  });

  it("migrate is the identity for current-version envelopes", () => {
    const v1 = {
      version: 1,
      savedAt: "2027-01-01T00:00:00.000Z",
      tables: { memories: [mem(1)] },
    };
    expect(migrate(v1)).toEqual({
      version: 1,
      savedAt: "2027-01-01T00:00:00.000Z",
      tables: { memories: [mem(1)] },
    });
  });

  it("migrate refuses future versions with storage_corrupt", () => {
    let caught: unknown;
    try {
      migrate({ version: 99, tables: {} });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(OsError);
    expect((caught as OsError).code).toBe("storage_corrupt");
  });

  it("a future-version vault file refuses to open; a v0 file migrates open", async () => {
    const rootFuture = newRoot();
    forgeVault(
      rootFuture,
      "home",
      { version: 99, savedAt: "2027-01-01T00:00:00.000Z", tables: {} },
      SECRET_A
    );
    await expect(openStore("home", { root: rootFuture, rootSecret: SECRET_A })).rejects.toMatchObject({
      code: "storage_corrupt",
    });

    const rootV0 = newRoot();
    forgeVault(rootV0, "home", { tables: { memories: [mem(4)] } }, SECRET_A);
    const store = await openStore("home", { root: rootV0, rootSecret: SECRET_A });
    expect((await store.table<TestMemory>("memories").get("mem_04"))?.id).toBe("mem_04");
  });

  it("forward compat: unknown table keys round-trip untouched", async () => {
    const root = newRoot();
    forgeVault(
      root,
      "home",
      {
        version: 1,
        savedAt: "2027-01-01T00:00:00.000Z",
        tables: { memories: [mem(1)], zz_future: [{ id: "zz_1", blob: 42 }] },
      },
      SECRET_A
    );
    const store = await openStore("home", { root, rootSecret: SECRET_A });
    await store.table<TestMemory>("memories").put(mem(2)); // forces a re-persist
    const decrypted = JSON.parse(keyringFor("home", SECRET_A).open(await store.exportEnvelope())) as {
      tables: Record<string, { id: string }[]>;
    };
    expect(decrypted.tables.zz_future).toEqual([{ id: "zz_1", blob: 42 }]);
    expect(decrypted.tables.memories.map((r) => r.id).sort()).toEqual(["mem_01", "mem_02"]);
  });
});
