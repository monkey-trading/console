/** Tests for one connection's chain points: where the next connection resumes, what it must send again, and the deadline's timer. */

import { describe, expect, it } from "vitest";

import { FrameSession, isBarePoint, RESUME_WINDOW_MS, resumeQuery, type Resume } from "./live-frames";
import { FakeScheduler, scriptedFrames } from "./test-kit";

const command = (seq: number, index = 0) => JSON.stringify({ offset: `${seq}:${index}`, type: "command", seq, ts: 1, cmd: { type: "tick" }, events: [] });
const frame = (msg: string, point = false) => JSON.stringify({ v: 2, n: 0, time: 1, msg, sig: "0x00", ...(point ? { pq: "p" } : {}) });
const HEARTBEAT = '{"type":"heartbeat","head":null}';

function session(resume: Resume | null = null, budgetMs = 7_000) {
  const scheduler = new FakeScheduler();
  const deadlines: string[] = [];
  const frames = scriptedFrames(budgetMs);
  const opened = new FrameSession(frames, resume, { scheduler, monotonicMs: () => scheduler.now, heartbeatMs: budgetMs - 2_000, onDeadline: (reason) => deadlines.push(reason) });
  /** Verifies `msg` in a frame and reports what its log message comes to, as the stream does. */
  const receive = (msg: string, point = false) => {
    const verdict = opened.verify(frame(msg, point));
    if (!verdict.ok) return verdict.reason;
    const { offset } = JSON.parse(msg) as { offset?: string };
    return offset === undefined ? "new" : opened.resent(offset, msg);
  };
  return { opened, scheduler, deadlines, receive };
}

describe("resumeQuery", () => {
  const shown = [{ offset: "1205:2", msg: command(1205, 2) }];

  it("starts the first connection at the live end", () => {
    expect(resumeQuery(null, 0)).toEqual({ query: "", withdrawn: [] });
  });

  it("resumes after the newest confirmed message within the window, its last millisecond included", () => {
    expect(resumeQuery({ after: "1204:0", shown, lastFrameMs: 1_000 }, 1_000 + RESUME_WINDOW_MS)).toEqual({ query: "&after=1204:0", withdrawn: [] });
  });

  it("sends the shown messages again from their first seq when nothing confirmed holds an offset", () => {
    expect(resumeQuery({ after: null, shown, lastFrameMs: 1_000 }, 1_000)).toEqual({ query: "&from=1205", withdrawn: [] });
    expect(resumeQuery({ after: null, shown: [], lastFrameMs: 1_000 }, 1_000)).toEqual({ query: "", withdrawn: [] });
  });

  it("starts at the live end past the window, withdrawing what was shown and never confirmed", () => {
    expect(resumeQuery({ after: "1204:0", shown, lastFrameMs: 1_000 }, 1_001 + RESUME_WINDOW_MS)).toEqual({ query: "", withdrawn: shown });
  });
});

describe("isBarePoint", () => {
  it("routes by the top-level type alone", () => {
    expect(isBarePoint('{"type":"point","n":3,"pq":"p"}')).toBe(true);
    expect(isBarePoint(frame('{"type":"point"}'))).toBe(false);
    expect(isBarePoint("not json")).toBe(false);
    expect(isBarePoint("null")).toBe(false);
  });
});

describe("a frame session", () => {
  it("holds what it shows until a chain point confirms it, then resumes after the newest confirmed offset", () => {
    const { opened, receive } = session();
    expect([receive(HEARTBEAT, true), receive(command(1205)), receive(command(1206))]).toEqual(["new", "new", "new"]);
    expect(opened.end(5)).toEqual({ after: null, shown: [{ offset: "1205:0", msg: command(1205) }, { offset: "1206:0", msg: command(1206) }], lastFrameMs: 5 });
    const again = session();
    again.receive(command(1205));
    again.receive(command(1206), true);
    expect(again.opened.confirmedOffset).toBe("1206:0");
    expect(again.opened.end(9)).toEqual({ after: "1206:0", shown: [], lastFrameMs: 9 });
  });

  it("takes a resent message once, unchanged, and shows what follows it", () => {
    const shown = [{ offset: "1205:0", msg: command(1205) }, { offset: "1205:1", msg: command(1205, 1) }];
    const { opened, receive } = session({ after: null, shown, lastFrameMs: 0 });
    expect([receive(command(1205)), receive(command(1205, 1)), receive(command(1206))]).toEqual(["again", "again", "new"]);
    expect(opened.end(0).shown.map((s) => s.offset)).toEqual(["1205:0", "1205:1", "1206:0"]);
  });

  it("shows a message of the resent seq that comes before the first one shown", () => {
    const { receive } = session({ after: null, shown: [{ offset: "1205:1", msg: command(1205, 1) }], lastFrameMs: 0 });
    expect([receive(command(1205)), receive(command(1205, 1))]).toEqual(["new", "again"]);
  });

  it("finds a resent message that differs, or one that skips the next shown, as a differing log", () => {
    const shown = [{ offset: "1205:0", msg: command(1205) }];
    expect(session({ after: "1204:0", shown, lastFrameMs: 0 }).receive(command(1205).replace("tick", "tock"))).toBe("differs");
    expect(session({ after: "1204:0", shown, lastFrameMs: 0 }).receive(command(1206))).toBe("differs");
  });

  it("keeps what an interrupted resend has not sent again for the connection after it", () => {
    const shown = [{ offset: "1205:0", msg: command(1205) }, { offset: "1206:0", msg: command(1206) }];
    const { opened, receive } = session({ after: "1204:0", shown, lastFrameMs: 0 });
    receive(command(1205));
    expect(opened.end(3)).toEqual({ after: "1204:0", shown, lastFrameMs: 3 });
  });

  it("fails the connection when the oldest unconfirmed frame waits past its deadline, and not a millisecond before", () => {
    const { scheduler, deadlines, receive } = session(null, 7_000);
    receive(command(1205));
    scheduler.advance(7_000);
    expect(deadlines).toEqual([]);
    scheduler.advance(1);
    expect(deadlines).toEqual(["no chain point in time"]);
  });

  it("stops the deadline once a chain point confirms, and runs it again from the next unconfirmed frame", () => {
    const { opened, scheduler, deadlines, receive } = session(null, 7_000);
    receive(command(1205));
    scheduler.advance(5_000);
    expect(opened.confirmPoint('{"type":"point","n":0,"pq":"p"}').ok).toBe(true);
    scheduler.advance(10_000);
    expect(deadlines).toEqual([]);
    receive(command(1206));
    scheduler.advance(7_001);
    expect(deadlines).toEqual(["no chain point in time"]);
  });

  it("runs no deadline once it has ended", () => {
    const { opened, scheduler, deadlines, receive } = session();
    receive(command(1205));
    opened.end(0);
    scheduler.advance(60_000);
    expect([deadlines, scheduler.pending()]).toEqual([[], 0]);
  });
});
