/** Tests for one connection's chain points: where the next connection resumes, what it must send again, and the deadline's timer. */

import { describe, expect, it } from "vitest";

import { FrameSession, isBarePoint, RESUME_WINDOW_MS, resumeQuery, withdrawnSpan, type Resume } from "./live-frames";
import { FakeScheduler, scriptedFrames } from "./test-kit";

const command = (seq: number, index = 0) => JSON.stringify({ offset: `${seq}:${index}`, type: "command", seq, ts: 1, cmd: { type: "tick" }, events: [] });
const frame = (msg: string, point = false) => JSON.stringify({ v: 2, n: 0, time: 1, msg, sig: "0x00", ...(point ? { pq: "p" } : {}) });
const HEARTBEAT = '{"type":"heartbeat","head":null}';

function session(resume: Resume | null = null, budgetMs = 7_000) {
  const scheduler = new FakeScheduler();
  const deadlines: string[] = [];
  /** Each batch of offsets a chain point confirmed, in order, and how many confirmations there were, those with no log message included. */
  const confirmed: string[][] = [];
  let points = 0;
  const frames = scriptedFrames(budgetMs);
  const opened = new FrameSession(frames, resume, {
    scheduler, monotonicMs: () => scheduler.now, heartbeatMs: budgetMs - 2_000, onDeadline: (reason) => deadlines.push(reason),
    onConfirmed: (shown) => { points += 1; if (shown.length > 0) confirmed.push(shown.map((s) => s.offset)); },
  });
  /** Verifies `msg` in a frame and takes it, reporting what its log message comes to, as the stream does once its own checks pass. */
  const receive = (msg: string, point = false) => {
    const verdict = opened.verify(frame(msg, point));
    if (!verdict.ok) return verdict.reason;
    const { offset } = JSON.parse(msg) as { offset?: string };
    return opened.take(offset === undefined ? null : { offset, msg, ts: 1 });
  };
  return { opened, scheduler, deadlines, receive, confirmed, points: () => points };
}

describe("resumeQuery", () => {
  const shown = [{ offset: "1205:2", msg: command(1205, 2), ts: 1 }];

  it("starts the first connection at the live end", () => {
    expect(resumeQuery(null, 0)).toEqual({ query: "", withdrawn: [] });
  });

  it("resumes after the newest confirmed message within the window, its last millisecond included", () => {
    expect(resumeQuery({ after: "1204:0", shown, lastFrameMs: 1_000 }, 1_000 + RESUME_WINDOW_MS)).toEqual({ query: "&after=1204:0", withdrawn: [] });
  });

  it("starts at the live end when nothing confirmed holds an offset, withdrawing what was shown: an unconfirmed offset never steers it", () => {
    expect(resumeQuery({ after: null, shown, lastFrameMs: 1_000 }, 1_000)).toEqual({ query: "", withdrawn: shown });
    expect(resumeQuery({ after: null, shown: [], lastFrameMs: 1_000 }, 1_000)).toEqual({ query: "", withdrawn: [] });
  });

  it("starts at the live end past the window, withdrawing what was shown and never confirmed", () => {
    expect(resumeQuery({ after: "1204:0", shown, lastFrameMs: 1_000 }, 1_001 + RESUME_WINDOW_MS)).toEqual({ query: "", withdrawn: shown });
  });
});

describe("withdrawnSpan", () => {
  it("names every offset and the earliest time a command among them was shown at, none when no command is withdrawn", () => {
    const checkpoint = { offset: "1206:1", msg: '{"offset":"1206:1","type":"checkpoint","seq":1206,"root":"0x00"}', ts: null };
    const later = { offset: "1207:0", msg: command(1207), ts: 9 };
    expect(withdrawnSpan([checkpoint, later, { offset: "1205:0", msg: command(1205), ts: 1 }], null)).toEqual({ offsets: ["1206:1", "1207:0", "1205:0"], fromMs: 1 });
    expect(withdrawnSpan([checkpoint], null)).toEqual({ offsets: ["1206:1"], fromMs: null });
    // A message a chain point confirmed is never taken away, whatever names it.
    expect(withdrawnSpan([checkpoint, later], "1206:1")).toEqual({ offsets: ["1207:0"], fromMs: later.ts });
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
    expect(opened.end(5)).toEqual({ after: null, shown: [{ offset: "1205:0", msg: command(1205), ts: 1 }, { offset: "1206:0", msg: command(1206), ts: 1 }], lastFrameMs: 5 });
    const again = session();
    again.receive(command(1205));
    again.receive(command(1206), true);
    expect(again.opened.confirmedOffset).toBe("1206:0");
    expect(again.opened.end(9)).toEqual({ after: "1206:0", shown: [], lastFrameMs: 9 });
  });

  it("takes a resent message once, unchanged, and shows what follows it", () => {
    const shown = [{ offset: "1205:0", msg: command(1205), ts: 1 }, { offset: "1205:1", msg: command(1205, 1), ts: 1 }];
    const { opened, receive } = session({ after: null, shown, lastFrameMs: 0 });
    expect([receive(command(1205)), receive(command(1205, 1)), receive(command(1206))]).toEqual(["again", "again", "new"]);
    expect(opened.end(0).shown.map((s) => s.offset)).toEqual(["1205:0", "1205:1", "1206:0"]);
  });

  it("finds a message that is not after the last one taken, or that comes before the next one shown, as a differing log", () => {
    expect(session({ after: "1205:0", shown: [], lastFrameMs: 0 }).receive(command(1205))).toBe("differs");
    expect(session({ after: "1205:0", shown: [], lastFrameMs: 0 }).receive(command(1204))).toBe("differs");
    const shown = [{ offset: "1205:1", msg: command(1205, 1), ts: 1 }];
    expect(session({ after: "1204:0", shown, lastFrameMs: 0 }).receive(command(1205))).toBe("differs");
    const fresh = session();
    expect([fresh.receive(command(1206)), fresh.receive(command(1205))]).toEqual(["new", "differs"]);
  });

  it("finds a shown message past the server's head as one it never logged", () => {
    const { opened } = session({ after: "1204:0", shown: [{ offset: "1205:0", msg: command(1205), ts: 1 }], lastFrameMs: 0 });
    expect([opened.beyondHead("1204:0"), opened.beyondHead(null), opened.beyondHead("1205:0"), opened.beyondHead("1300:2")]).toEqual([true, true, false, false]);
    expect(session().opened.beyondHead(null)).toBe(false);
  });

  it("gives up what was shown and not confirmed, on this connection and the one it resumes, and resumes with none", () => {
    const shown = [{ offset: "1205:0", msg: command(1205), ts: 1 }, { offset: "1206:0", msg: command(1206), ts: 1 }];
    const { opened, receive } = session({ after: "1204:0", shown, lastFrameMs: 0 });
    receive(command(1205));
    expect(opened.abandon().map((s) => s.offset)).toEqual(["1205:0", "1206:0"]);
    expect(opened.end(0)).toEqual({ after: "1204:0", shown: [], lastFrameMs: 0 });
  });

  it("finds a resent message that differs, or one that skips the next shown, as a differing log", () => {
    const shown = [{ offset: "1205:0", msg: command(1205), ts: 1 }];
    expect(session({ after: "1204:0", shown, lastFrameMs: 0 }).receive(command(1205).replace("tick", "tock"))).toBe("differs");
    expect(session({ after: "1204:0", shown, lastFrameMs: 0 }).receive(command(1206))).toBe("differs");
  });

  it("keeps what an interrupted resend has not sent again for the connection after it", () => {
    const shown = [{ offset: "1205:0", msg: command(1205), ts: 1 }, { offset: "1206:0", msg: command(1206), ts: 1 }];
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

  it("passes on each log message once a chain point confirms it, in order, a point's own message included", () => {
    const { opened, receive, confirmed, points } = session();
    receive(command(1205));
    receive(command(1206));
    expect(confirmed).toEqual([]);
    receive(command(1207), true);
    expect(opened.confirmPoint('{"type":"point","n":0,"pq":"p"}').ok).toBe(true);
    receive(command(1208));
    expect(opened.confirmPoint('{"type":"point","n":0,"pq":"p"}').ok).toBe(true);
    // The point's frame confirms what came before it and its own message once it is taken.
    expect(confirmed).toEqual([["1205:0", "1206:0", "1207:0"], ["1208:0"]]);
    expect(points()).toBe(3); // the bare point after 1207, with no new log message, still confirms
  });

  it("passes on nothing a point's frame confirms until the frame is taken, and nothing at all for a frame the stream refuses", () => {
    const { opened, receive, confirmed, points } = session();
    receive(command(1205));
    expect(opened.verify(frame(command(1206), true)).ok).toBe(true);
    expect([confirmed, points(), opened.pending().map((s) => s.offset)]).toEqual([[], 0, ["1205:0"]]);
    // The stream refused the frame after its signatures verified, as for a signer the vault has put aside: the connection ends on it.
    expect(opened.end(0)).toEqual({ after: null, shown: [{ offset: "1205:0", msg: command(1205), ts: 1 }], lastFrameMs: 0 });
    expect([confirmed, points()]).toEqual([[], 0]);
  });

  it("names what was shown and not confirmed, on this connection and the one it resumes, newest last", () => {
    const shown = [{ offset: "1205:0", msg: command(1205), ts: 1 }, { offset: "1206:0", msg: command(1206), ts: 1 }];
    const { opened, receive } = session({ after: "1204:0", shown, lastFrameMs: 0 });
    receive(command(1205));
    expect(opened.pending().map((s) => s.offset)).toEqual(["1205:0", "1206:0"]);
    receive(command(1206), true);
    expect(opened.pending()).toEqual([]);
  });

  it("passes on a message an earlier connection showed once this one confirms it, and never one it withdrew", () => {
    const shown = [{ offset: "1205:0", msg: command(1205), ts: 1 }];
    const { opened, receive, confirmed } = session({ after: "1204:0", shown, lastFrameMs: 0 });
    expect(receive(command(1205), true)).toBe("again");
    expect([confirmed, opened.end(0).shown]).toEqual([[["1205:0"]], []]);
  });

  it("runs no deadline once it has ended", () => {
    const { opened, scheduler, deadlines, receive } = session();
    receive(command(1205));
    opened.end(0);
    scheduler.advance(60_000);
    expect([deadlines, scheduler.pending()]).toEqual([[], 0]);
  });
});
