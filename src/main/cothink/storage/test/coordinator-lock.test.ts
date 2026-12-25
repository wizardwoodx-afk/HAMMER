import { describe, expect, it } from "vitest";
import { nowIso } from "@co-think/contracts";
import { CoordinatorLock, CoordinatorLockError, openAndMigrate } from "@co-think/storage";

function freshDb() {
  return openAndMigrate({ path: ":memory:" }, nowIso());
}

describe("coordinator lock", () => {
  it("reclaims a lock whose process is gone", () => {
    const db = freshDb();
    const at = nowIso();
    db.prepare(`INSERT INTO settings (key, value_json) VALUES ('coordinator-lock', ?)`).run(
      JSON.stringify({ instanceId: "dead-instance", acquiredAt: at, pid: 999_999 }),
    );
    const lock = new CoordinatorLock(db, "new-instance");
    expect(() => lock.acquire(at)).not.toThrow();
    expect(lock.current()?.instanceId).toBe("new-instance");
  });

  it("refuses a lock held by a live process", () => {
    const db = freshDb();
    const at = nowIso();
    db.prepare(`INSERT INTO settings (key, value_json) VALUES ('coordinator-lock', ?)`).run(
      JSON.stringify({ instanceId: "live-instance", acquiredAt: at, pid: process.ppid }),
    );
    const lock = new CoordinatorLock(db, "new-instance");
    expect(() => lock.acquire(at)).toThrow(CoordinatorLockError);
  });

  it("releases only its own lock", () => {
    const db = freshDb();
    const at = nowIso();
    db.prepare(`INSERT INTO settings (key, value_json) VALUES ('coordinator-lock', ?)`).run(
      JSON.stringify({ instanceId: "someone-else", acquiredAt: at, pid: 999_998 }),
    );
    const lock = new CoordinatorLock(db, "mine");
    lock.release();
    expect(lock.current()?.instanceId).toBe("someone-else");
  });
});
