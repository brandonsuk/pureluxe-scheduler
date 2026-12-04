import twilio from "twilio";
import { env } from "@/lib/env";
import { cancelCalendarEvent, cancelCalendarEventByAppointmentId, createCalendarEvent } from "@/lib/google-calendar";
import { sendCancellationNotifications } from "@/lib/notifications";
import { fetchDayAppointments, fetchSlotDayEndTime, validateCandidateSlot } from "@/lib/scheduler";
import { supabaseAdmin } from "@/lib/supabase";
import { addMins, todayIsoDate } from "@/lib/time";
import { markAirtableAppointmentCancelled, markAirtableAppointmentConfirmed } from "@/lib/airtable-sync";

type AppointmentRow = {
  id: string;
  date: string;
  start_time: string;
  end_time?: string;
  duration_mins?: number;
  client_name?: string;
  client_email: string;
  client_phone: string;
  address?: string;
  lat?: number;
  lng?: number;
  readiness_level?: string;
  google_event_id: string | null;
  thomas_event_id?: string | null;
};

function xmlResponse(message: string, status = 200): Response {
  const escaped = message
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");

  return new Response(`<?xml version="1.0" encoding="UTF-8"?><Response><Message>${escaped}</Message></Response>`, {
    status,
    headers: { "Content-Type": "text/xml; charset=utf-8" },
  });
}

function normalizeDigits(phone: string): string {
  return phone.replace(/[^\d+]/g, "");
}

function phoneCandidates(rawFrom: string): string[] {
  const normalized = normalizeDigits(rawFrom);
  const out = new Set<string>([normalized]);

  const digitsOnly = normalized.replace(/^\+/, "");
  if (digitsOnly.startsWith("44")) {
    out.add(`0${digitsOnly.slice(2)}`);
  }
  if (digitsOnly.startsWith("0")) {
    out.add(`+44${digitsOnly.slice(1)}`);
  }

  // Bookings store numbers in several spaced formats ("+44 7894328018",
  // "07894 328018"), so match those too or replies never find the booking.
  const national = digitsOnly.startsWith("44") ? digitsOnly.slice(2) : digitsOnly.replace(/^0/, "");
  if (national.length === 10) {
    out.add(`+44 ${national}`);
    out.add(`+44 ${national.slice(0, 4)} ${national.slice(4)}`);
    out.add(`0${national.slice(0, 4)} ${national.slice(4)}`);
    out.add(`0${national.slice(0, 4)} ${national.slice(4, 7)} ${national.slice(7)}`);
    out.add(`44${national}`);
  }

  return [...out].filter(Boolean);
}

function upcomingSortKey(appt: AppointmentRow): string {
  return `${appt.date} ${appt.start_time.slice(0, 5)}`;
}

function parseBody(formBody: string): Record<string, string> {
  const params = new URLSearchParams(formBody);
  const out: Record<string, string> = {};
  for (const [k, v] of params.entries()) out[k] = v;
  return out;
}


function commandIsCancel(body: string): boolean {
  return /\bCA\b/i.test(body) || /\bcancel/i.test(body);
}

function commandIsUndo(body: string): boolean {
  return body.trim().toUpperCase() === "UNDO";
}

// Customer confirming attendance in reply to the 24h reminder ("Reply YES").
function commandIsConfirm(body: string): boolean {
  return (
    /\b(yes|yes+|yep|yeah|yup|ya|yea|confirm(ed|ing)?)\b/i.test(body) ||
    /^\s*(y|ok|okay|k)(\s|[.!,]|$)/i.test(body) ||
    /^\s*(👍|✅|👌)/u.test(body)
  );
}

function possibleRequestUrls(request: Request): string[] {
  const direct = request.url;
  const host = request.headers.get("x-forwarded-host") || request.headers.get("host");
  const proto = request.headers.get("x-forwarded-proto") || "https";
  const path = new URL(request.url).pathname;

  const candidates = new Set<string>([direct]);
  if (host) candidates.add(`${proto}://${host}${path}`);
  return [...candidates];
}

function isValidTwilioRequest(request: Request, formBody: string): boolean {
  const signature = request.headers.get("x-twilio-signature");
  if (!signature || !env.twilioAuthToken) return false;

  const params = parseBody(formBody);
  return possibleRequestUrls(request).some((url) => twilio.validateRequest(env.twilioAuthToken, signature, url, params));
}

async function forwardToThomas(from: string, body: string): Promise<void> {
  if (!env.twilioSid || !env.twilioAuthToken || !env.twilioPhoneNumber) return;
  const client = twilio(env.twilioSid, env.twilioAuthToken);
  await client.messages.create({
    from: env.twilioPhoneNumber,
    to: "+447803424399",
    body: `Lead ${from}: ${body}`,
  });
}

export async function POST(request: Request) {
  const formBody = await request.text();

  if (!isValidTwilioRequest(request, formBody)) {
    return xmlResponse("Unauthorized request.", 401);
  }

  const payload = parseBody(formBody);
  const from = payload.From || "";
  const body = payload.Body || "";

  // Forward every inbound lead message to Thomas, except plain CA cancellations
  if (body.trim().toUpperCase() !== "CA") {
    forwardToThomas(from, body).catch((e) => {
      // eslint-disable-next-line no-console
      console.error("inbound_sms_forward_thomas_failed", e);
    });
  }

  if (commandIsUndo(body)) {
    const numbers = phoneCandidates(from);
    const today = todayIsoDate();

    const { data: cancelledAppointments, error: cancelledLookupError } = await supabaseAdmin
      .from("appointments")
      .select("id,date,start_time,duration_mins,client_name,client_email,client_phone,address,lat,lng,readiness_level,google_event_id")
      .eq("status", "cancelled")
      .gte("date", today)
      .in("client_phone", numbers);

    if (cancelledLookupError) {
      // eslint-disable-next-line no-console
      console.error("inbound_sms_undo_lookup_failed", cancelledLookupError);
      return xmlResponse("We couldn't process that right now. Please call us.", 500);
    }

    const candidateList = ((cancelledAppointments || []) as AppointmentRow[]).sort((a, b) =>
      upcomingSortKey(a).localeCompare(upcomingSortKey(b)),
    );
    const toRestore = candidateList[0];

    if (!toRestore) {
      return xmlResponse("No recently cancelled upcoming booking found for this number.");
    }

    if (
      typeof toRestore.duration_mins !== "number"
      || typeof toRestore.lat !== "number"
      || typeof toRestore.lng !== "number"
    ) {
      return xmlResponse("We couldn't restore that booking automatically. Please call us to rebook.");
    }

    const existing = await fetchDayAppointments(toRestore.date);
    const availability = await validateCandidateSlot({
      date: toRestore.date,
      start_time: toRestore.start_time,
      duration_mins: toRestore.duration_mins,
      location: { lat: toRestore.lat, lng: toRestore.lng },
      dayEndTime: await fetchSlotDayEndTime(toRestore.date, toRestore.start_time),
    }, existing);

    if (!availability.valid) {
      return xmlResponse("That slot is no longer available. Please reply to arrange a new time.");
    }

    const endTime = addMins(toRestore.start_time, toRestore.duration_mins);
    let googleEventId: string | null = null;
    try {
      googleEventId = await createCalendarEvent({
        appointmentId: toRestore.id,
        date: toRestore.date,
        startTime: toRestore.start_time.slice(0, 5),
        endTime,
        clientName: toRestore.client_name || "Lead",
        clientPhone: toRestore.client_phone,
        clientEmail: toRestore.client_email,
        address: toRestore.address || "",
        readinessLevel: toRestore.readiness_level || "unsure",
        durationMins: toRestore.duration_mins,
      });
    } catch (calendarError) {
      // eslint-disable-next-line no-console
      console.error("inbound_sms_undo_calendar_create_failed", calendarError);
    }

    const { error: restoreError } = await supabaseAdmin
      .from("appointments")
      .update({
        status: "confirmed",
        google_event_id: googleEventId,
      })
      .eq("id", toRestore.id);

    if (restoreError) {
      // eslint-disable-next-line no-console
      console.error("inbound_sms_undo_restore_failed", restoreError);
      return xmlResponse("We couldn't restore that booking right now. Please call us.", 500);
    }

    return xmlResponse(`Your appointment on ${toRestore.date} at ${toRestore.start_time.slice(0, 5)} is restored.`);
  }

  if (!commandIsCancel(body)) {
    // "YES" (or similar) in reply to the 24h reminder = attendance confirmation.
    if (commandIsConfirm(body)) {
      const confirmNumbers = phoneCandidates(from);
      const { data: upcoming } = await supabaseAdmin
        .from("appointments")
        .select("id")
        .eq("status", "confirmed")
        .gte("date", todayIsoDate())
        .in("client_phone", confirmNumbers)
        .order("date", { ascending: true })
        .order("start_time", { ascending: true })
        .limit(1);

      const appt = (upcoming || [])[0] as { id: string } | undefined;
      if (appt) {
        await supabaseAdmin
          .from("appointments")
          .update({ confirmed_at: new Date().toISOString() })
          .eq("id", appt.id);
        markAirtableAppointmentConfirmed(from).catch((e) => {
          // eslint-disable-next-line no-console
          console.error("inbound_sms_confirm_airtable_sync_failed", e);
        });
        return xmlResponse("Thanks, that's confirmed. See you tomorrow!");
      }
      // No upcoming booking found for this number — acknowledge gently.
      return xmlResponse("Thanks! We couldn't find an upcoming booking for this number, so please call us if you're unsure.");
    }
    return xmlResponse("Reply CA to cancel, or UNDO to restore your next appointment.");
  }

  const numbers = phoneCandidates(from);
  const today = todayIsoDate();

  const { data: appointments, error } = await supabaseAdmin
    .from("appointments")
    .select("id,date,start_time,client_name,client_email,client_phone,address,google_event_id,thomas_event_id")
    .eq("status", "confirmed")
    .gte("date", today)
    .in("client_phone", numbers);

  if (error) {
    // eslint-disable-next-line no-console
    console.error("inbound_sms_lookup_failed", error);
    return xmlResponse("We couldn't process that right now. Please call us to cancel.", 500);
  }

  const appointmentList = ((appointments || []) as AppointmentRow[]).sort((a, b) =>
    upcomingSortKey(a).localeCompare(upcomingSortKey(b)),
  );
  const nextAppt = appointmentList[0];

  if (!nextAppt) {
    return xmlResponse("No upcoming booking found for this number.");
  }

  const { error: cancelError } = await supabaseAdmin
    .from("appointments")
    .update({ status: "cancelled" })
    .eq("id", nextAppt.id);

  if (cancelError) {
    // eslint-disable-next-line no-console
    console.error("inbound_sms_cancel_failed", cancelError);
    return xmlResponse("We couldn't cancel that booking right now. Please call us.", 500);
  }

  // Sync cancellation back to Airtable CRM (fire-and-forget)
  markAirtableAppointmentCancelled(nextAppt.client_phone, nextAppt.client_email, nextAppt.date).catch((e) => {
    // eslint-disable-next-line no-console
    console.error("inbound_sms_airtable_sync_failed", e);
  });

  try {
    if (nextAppt.google_event_id) {
      await cancelCalendarEvent(nextAppt.google_event_id);
    } else {
      await cancelCalendarEventByAppointmentId(nextAppt.id);
    }
    if (nextAppt.thomas_event_id && env.googleOpenSlotsCalendarId) {
      await cancelCalendarEvent(nextAppt.thomas_event_id, env.googleOpenSlotsCalendarId);
    }
  } catch (calendarError) {
    // eslint-disable-next-line no-console
    console.error("inbound_sms_calendar_cancel_failed", calendarError);
  }

  await sendCancellationNotifications({
    clientName: nextAppt.client_name,
    address: nextAppt.address,
    clientEmail: nextAppt.client_email,
    clientPhone: nextAppt.client_phone,
    date: nextAppt.date,
    startTime: nextAppt.start_time,
  }, { sendSms: false });

  // The cancellation email carries the Rebook button; the SMS rebook link is the Twilio XML reply below.

  const rescheduleParams = new URLSearchParams({
    name: nextAppt.client_name || "",
    phone: nextAppt.client_phone,
    email: nextAppt.client_email,
    qualified: "1",
    ...(nextAppt.address ? { address: nextAppt.address } : {}),
  });
  const rescheduleLink = `${env.funnelBaseUrl}/book?${rescheduleParams.toString()}`;

  return xmlResponse(`Appointment cancelled. Rebook here (details saved): ${rescheduleLink}`);
}
