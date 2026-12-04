import { beforeEach, describe, expect, it, vi } from "vitest";

let dayBlocks: { id: string; date: string; start_time: string; end_time: string; lat: number; lng: number }[] = [];
const inserts: Record<string, unknown>[] = [];

vi.mock("@/lib/env", () => ({ env: { adminPassword: "pw", googleOpenSlotsCalendarId: "" } }));
vi.mock("@/lib/cors", () => ({ corsOptions: () => null }));
vi.mock("@/lib/http", () => ({
  jsonOk: (b: unknown) => new Response(JSON.stringify(b), { status: 200 }),
  jsonError: (m: string, _r: Request, s = 400) => new Response(JSON.stringify({ error: m }), { status: s }),
}));
const validate = vi.fn(async () => ({ valid: false, reason: "max_drive" }));
const dayEnd = vi.fn(async (_date: string, _time: string): Promise<string | undefined> => "18:00");
vi.mock("@/lib/scheduler", () => ({
  fetchDayAppointments: async () => dayBlocks,
  fetchSlotDayEndTime: dayEnd,
  validateCandidateSlot: validate,
}));
vi.mock("@/lib/notifications", () => ({ sendBookingNotifications: vi.fn(async () => undefined) }));
vi.mock("@/lib/google-calendar", () => ({ createCalendarEvent: vi.fn(async () => null), cancelCalendarEvent: vi.fn(async () => undefined) }));
const booked = vi.fn(async (..._args: unknown[]) => undefined);
vi.mock("@/lib/airtable-sync", () => ({ markAirtableAppointmentBooked: booked }));
const lookups: { column: string; values: string[] }[] = [];
vi.mock("@/lib/supabase", () => {
  const chain: Record<string, unknown> = {};
  Object.assign(chain, {
    select: () => chain, eq: () => chain, gte: () => chain, or: async () => ({ data: [], error: null }),
    in: async (column: string, values: string[]) => { lookups.push({ column, values }); return { data: [], error: null }; },
    insert: (row: Record<string, unknown>) => { inserts.push(row); return { select: () => ({ single: async () => ({ data: { id: "a1", ...row }, error: null }) }) }; },
    update: () => ({ eq: async () => ({ error: null }), in: async () => ({ error: null }) }),
  });
  return { supabaseAdmin: { from: () => chain } };
});

const { POST } = await import("@/app/api/book/route");
const day = (n: number) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
const base = {
  date: day(2), start_time: "10:00", duration_mins: 60, client_name: "Test Lead", client_phone: "07000000000",
  client_email: "t@example.com", address: "1 Test Street, EH1 1AA", lat: 55.95, lng: -3.19, readiness_level: "ready",
};
const call = (extra: Record<string, unknown>) =>
  POST(new Request("http://x/api/book", { method: "POST", body: JSON.stringify({ ...base, ...extra }) }));

describe("POST /api/book force (CRM book anyway)", () => {
  beforeEach(() => { dayBlocks = []; inserts.length = 0; lookups.length = 0; validate.mockClear(); booked.mockClear(); });

  it("without force, normal validation still refuses the slot", async () => {
    expect((await call({})).status).toBe(409);
    expect(validate).toHaveBeenCalledTimes(1);
    expect(inserts).toHaveLength(0);
  });
  it("re-checks with the open-hours day end, as the slot search does (evening slots were refused)", async () => {
    await call({ start_time: "17:45" });
    expect(dayEnd).toHaveBeenCalledWith(base.date, "17:45");
    expect(validate).toHaveBeenCalledWith(expect.objectContaining({ start_time: "17:45", dayEndTime: "18:00" }), []);
  });
  it("force with a wrong or missing password is refused and books nothing", async () => {
    expect((await call({ force: true, admin_password: "no" })).status).toBe(401);
    expect((await call({ force: true })).status).toBe(401);
    expect(inserts).toHaveLength(0);
  });
  it("force with the admin password skips the drive/open-hours checks and books", async () => {
    const r = await call({ force: true, admin_password: "pw" });
    expect(r.status).toBe(200);
    expect(validate).not.toHaveBeenCalled();
    expect(inserts).toHaveLength(1);
    expect(inserts[0]).toMatchObject({ date: base.date, start_time: "10:00", end_time: "11:00" });
  });
  it("force never double-books over a visit or calendar block", async () => {
    dayBlocks = [{ id: "b", date: base.date, start_time: "10:30:00", end_time: "11:30:00", lat: 0, lng: 0 }];
    expect((await call({ force: true, admin_password: "pw" })).status).toBe(409);
    dayBlocks = [{ id: "b", date: base.date, start_time: "11:00:00", end_time: "12:00:00", lat: 0, lng: 0 }];
    expect((await call({ force: true, admin_password: "pw" })).status).toBe(200);
  });
  it("force refuses a past date", async () => {
    expect((await call({ force: true, admin_password: "pw", date: day(-1) })).status).toBe(422);
  });
});

describe("POST /api/book: CRM leads (no email, short address, exact Airtable row)", () => {
  beforeEach(() => { dayBlocks = []; inserts.length = 0; lookups.length = 0; booked.mockClear(); });

  it("books a lead with no email (CRM-added lead) and stores it as empty", async () => {
    const { client_email: _drop, ...noEmail } = base;
    const r = await POST(new Request("http://x/api/book", {
      method: "POST", body: JSON.stringify({ ...noEmail, force: true, admin_password: "pw" }),
    }));
    expect(r.status).toBe(200);
    expect(inserts[0]).toMatchObject({ client_email: "" });
    // Rebook check looks up the phone only, never every booking with an empty email.
    expect(lookups.map((l) => l.column)).toEqual(["client_phone"]);
  });

  it("accepts an empty-string email and a short address", async () => {
    expect((await call({ force: true, admin_password: "pw", client_email: "", address: "G1" })).status).toBe(200);
  });

  it("still refuses a malformed email", async () => {
    expect((await call({ force: true, admin_password: "pw", client_email: "not-an-email" })).status).toBe(422);
  });

  it("rebook check matches the phone in every stored format", async () => {
    await call({ force: true, admin_password: "pw", client_phone: "+447700900123" });
    const phones = lookups.find((l) => l.column === "client_phone")!.values;
    expect(phones).toEqual(expect.arrayContaining(["+447700900123", "07700900123", "+44 7700900123", "+44 7700 900123"]));
  });

  it("passes the CRM's Airtable record id through to the Airtable sync", async () => {
    await call({ force: true, admin_password: "pw", airtable_record_id: "recEtUI4yUosUVj6o" });
    expect(booked).toHaveBeenCalledTimes(1);
    expect(booked.mock.calls[0][4]).toEqual({ recordId: "recEtUI4yUosUVj6o" });
  });

  it("refuses a malformed Airtable record id", async () => {
    expect((await call({ force: true, admin_password: "pw", airtable_record_id: "rec\"x" })).status).toBe(422);
  });
});
