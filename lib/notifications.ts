import { Resend } from "resend";
import twilio from "twilio";
import { env } from "@/lib/env";
import { supabaseAdmin } from "@/lib/supabase";
import { manageUrl } from "@/lib/manage-links";

// Allan, our surveyor, does the quote visits. Customer replies still forward to Tomasz
// (app/api/twilio/inbound-sms), so only the number shown to customers changes here.
export const SURVEYOR_PHONE = "07553364028";

const resend = env.resendApiKey ? new Resend(env.resendApiKey) : null;
const twilioClient = env.twilioSid && env.twilioAuthToken ? twilio(env.twilioSid, env.twilioAuthToken) : null;

type BookingPayload = {
  appointmentId?: string;
  clientName: string;
  clientEmail: string;
  clientPhone: string;
  date: string;
  startTime: string;
  durationMins: number;
  address: string;
  readinessLevel: string;
};

function emailShell(title: string, bodyHtml: string): string {
  return `<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width,initial-scale=1" />
    <title>${title}</title>
  </head>
  <body style="margin:0;background:#f5f2ea;font-family:Arial,sans-serif;color:#171717;">
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#f5f2ea;padding:24px 12px;">
      <tr>
        <td align="center">
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:620px;background:#ffffff;border-radius:14px;overflow:hidden;border:1px solid #e7dfcf;">
            <tr>
              <td style="background:#171717;padding:20px 24px;">
                <p style="margin:0;color:#d5b36a;font-size:12px;letter-spacing:2px;text-transform:uppercase;">PureLuxe</p>
                <h1 style="margin:8px 0 0 0;color:#ffffff;font-size:22px;font-weight:700;">Scotland&apos;s Finest Bathrooms</h1>
              </td>
            </tr>
            <tr>
              <td style="padding:24px;">
                ${bodyHtml}
              </td>
            </tr>
            <tr>
              <td style="padding:16px 24px;border-top:1px solid #eee7d9;background:#fbf8f1;">
                <p style="margin:0;color:#5f5a4f;font-size:12px;">PureLuxe Bathrooms • Glasgow-Edinburgh Corridor</p>
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`;
}

// Cancel / Reschedule buttons for customer emails (signed links to /api/manage).
function manageButtonsHtml(appointmentId: string): string {
  return `
    <table role="presentation" cellspacing="0" cellpadding="0" style="margin:18px 0 0 0;">
      <tr>
        <td style="padding:0 10px 10px 0;"><a href="${manageUrl(appointmentId, "reschedule")}" style="display:inline-block;background:#d5b36a;color:#171717;font-weight:700;padding:12px 22px;border-radius:8px;text-decoration:none;font-size:15px;">Reschedule</a></td>
        <td style="padding:0 0 10px 0;"><a href="${manageUrl(appointmentId, "cancel")}" style="display:inline-block;background:#ffffff;color:#171717;font-weight:700;padding:11px 21px;border-radius:8px;text-decoration:none;font-size:15px;border:1px solid #171717;">Cancel visit</a></td>
      </tr>
    </table>`;
}

function manageLinksText(appointmentId?: string): string {
  if (!appointmentId) return "Reply with the word CA to this email if you need to cancel your appointment.";
  return `Need to change it? Reschedule: ${manageUrl(appointmentId, "reschedule")}\nCancel: ${manageUrl(appointmentId, "cancel")}`;
}

function bookingLeadHtml(payload: BookingPayload): string {
  return emailShell(
    "Booking Confirmed",
    `
    <h2 style="margin:0 0 14px 0;color:#171717;font-size:24px;">Your appointment is confirmed</h2>
    <p style="margin:0 0 18px 0;color:#2f2f2f;line-height:1.6;">Thanks ${payload.clientName}, your quote visit is booked.</p>
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border:1px solid #ece3d0;border-radius:10px;background:#fffcf6;">
      <tr><td style="padding:14px 16px;">
        <p style="margin:0 0 8px 0;"><strong>Date:</strong> ${payload.date}</p>
        <p style="margin:0 0 8px 0;"><strong>Time:</strong> ${payload.startTime}</p>
        <p style="margin:0 0 8px 0;"><strong>Duration:</strong> ${payload.durationMins} mins</p>
        <p style="margin:0;"><strong>Address:</strong> ${payload.address}</p>
      </td></tr>
    </table>
    <p style="margin:16px 0 8px 0;color:#2f2f2f;line-height:1.6;">Allan, our surveyor, will be coming to quote. If needed, call him on <strong>${SURVEYOR_PHONE}</strong>.</p>
    ${payload.appointmentId ? manageButtonsHtml(payload.appointmentId) : `<p style="margin:0;color:#2f2f2f;line-height:1.6;">To cancel by email, reply with <strong>CA</strong>.</p>`}
  `,
  );
}

// Funnel booking page with the customer's details prefilled (used to rebook).
function rebookLink(p: { clientName?: string; clientPhone: string; clientEmail: string; address?: string }): string {
  const params = new URLSearchParams({
    name: p.clientName || "",
    phone: p.clientPhone,
    email: p.clientEmail,
    qualified: "1",
    ...(p.address ? { address: p.address } : {}),
  });
  return `${env.funnelBaseUrl}/book?${params.toString()}`;
}

function cancellationLeadHtml(date: string, startTime: string, rebookUrl: string): string {
  return emailShell(
    "Appointment Cancelled",
    `
    <h2 style="margin:0 0 14px 0;color:#171717;font-size:24px;">Your appointment has been cancelled</h2>
    <p style="margin:0 0 18px 0;color:#2f2f2f;line-height:1.6;">Your PureLuxe appointment on <strong>${date}</strong> at <strong>${startTime}</strong> is now cancelled.</p>
    <p style="margin:0 0 16px 0;color:#2f2f2f;line-height:1.6;">Cancelled by mistake, or want a different time? Rebook in a minute, your details are already saved.</p>
    <a href="${rebookUrl}" style="display:inline-block;background:#d5b36a;color:#171717;font-weight:700;padding:14px 28px;border-radius:8px;text-decoration:none;font-size:15px;">Rebook my visit</a>
  `,
  );
}

// Phone notification to Brandon + Tomasz through the CRM app. Never throws, gives up after 4s, off when env unset.
function shortDate(date: string): string {
  const d = new Date(`${date}T12:00:00Z`);
  if (Number.isNaN(d.getTime())) return date;
  return d.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
}

export async function sendPushAlert(msg: { kind: "booking" | "cancel"; title: string; body: string; url?: string; tag?: string }) {
  if (!env.pushSendUrl || !env.pushSendSecret) return;
  try {
    const res = await fetch(env.pushSendUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Push-Secret": env.pushSendSecret },
      body: JSON.stringify(msg),
      signal: AbortSignal.timeout(4000),
    });
    if (!res.ok) console.warn("push_alert_failed", res.status, (await res.text()).slice(0, 200));
  } catch (error) {
    console.warn("push_alert_failed", error instanceof Error ? error.message : String(error));
  }
}

export async function sendBookingNotifications(payload: BookingPayload) {
  const leadEmailText = `PureLuxe booking confirmed: ${payload.date} at ${payload.startTime} (${payload.durationMins} mins) at ${payload.address}.

Allan, our surveyor, will be coming to quote. His number is ${SURVEYOR_PHONE} in case you need it.

${manageLinksText(payload.appointmentId)}`;
  const leadSmsText = `PureLuxe booking confirmed: ${payload.date} at ${payload.startTime} (${payload.durationMins} mins), ${payload.address}. Allan ${SURVEYOR_PHONE}. Reply CA to cancel.`;
  const adminText = `New booking: ${payload.clientName}, ${payload.date} ${payload.startTime}, ${payload.address}, ${payload.durationMins} mins, readiness: ${payload.readinessLevel}.`;

  await Promise.allSettled([
    sendEmail(payload.clientEmail, "Your PureLuxe appointment is confirmed", leadEmailText, {
      html: bookingLeadHtml(payload),
    }),
    sendSms(payload.clientPhone, leadSmsText),
    sendEmail("admin@pureluxe.co.uk", "New PureLuxe booking", adminText),
    sendPushAlert({
      kind: "booking",
      title: "📅 New booking",
      body: `${payload.clientName} · ${shortDate(payload.date)} ${payload.startTime} · ${payload.address}`,
      url: "/?tab=visits",
      tag: payload.appointmentId ? `booking-${payload.appointmentId}` : undefined,
    }),
  ]);
}

export async function sendCancellationNotifications(
  payload: Pick<BookingPayload, "clientEmail" | "clientPhone" | "date" | "startTime"> & {
    clientName?: string;
    address?: string;
  },
  options?: { sendSms?: boolean },
) {
  const text = `PureLuxe: your appointment on ${payload.date} at ${payload.startTime} is cancelled.`;
  const rebookUrl = rebookLink(payload);
  const emailText = `${text}\n\nCancelled by mistake, or want a different time? Rebook here (details saved): ${rebookUrl}`;
  const adminText = `Cancellation: ${payload.date} ${payload.startTime}. Lead email: ${payload.clientEmail}. Lead phone: ${payload.clientPhone}.`;
  const sendSmsEnabled = options?.sendSms ?? true;
  await Promise.allSettled([
    sendEmail(payload.clientEmail, "Your PureLuxe appointment was cancelled", emailText, {
      html: cancellationLeadHtml(payload.date, payload.startTime, rebookUrl),
    }),
    sendEmail(env.adminAlertEmail, "PureLuxe booking cancelled", adminText),
    ...(sendSmsEnabled ? [sendSms(payload.clientPhone, text)] : []),
    sendPushAlert({
      kind: "cancel",
      title: "❌ Visit cancelled",
      body: [payload.clientName, `${shortDate(payload.date)} ${payload.startTime}`, payload.address].filter(Boolean).join(" · "),
      url: "/?tab=visits",
    }),
  ]);
}

// ---------------------------------------------------------------------------
// Rate limiting
// ---------------------------------------------------------------------------

const SMS_RECIPIENT_LIMIT = 20;
const EMAIL_RECIPIENT_LIMIT = 20;
const SMS_DAILY_LIMIT = 500;
const EMAIL_DAILY_LIMIT = 500;

function todayKey(): string {
  return new Date().toISOString().slice(0, 10);
}

function isAdminAddress(address: string): boolean {
  return address.endsWith("@pureluxebathrooms.co.uk") || address === env.adminAlertEmail;
}

async function getRateLimitCount(key: string): Promise<number> {
  const { data } = await supabaseAdmin
    .from("message_rate_limits")
    .select("count")
    .eq("key", key)
    .maybeSingle();
  return (data as { count: number } | null)?.count ?? 0;
}

async function incrementRateLimit(key: string): Promise<void> {
  const current = await getRateLimitCount(key);
  await supabaseAdmin.from("message_rate_limits").upsert(
    { key, count: current + 1, updated_at: new Date().toISOString() },
    { onConflict: "key" },
  );
}

async function checkSmsAllowed(to: string): Promise<boolean> {
  const [recipientCount, dailyCount] = await Promise.all([
    getRateLimitCount(`sms:recipient:${to}`),
    getRateLimitCount(`sms:day:${todayKey()}`),
  ]);
  if (recipientCount >= SMS_RECIPIENT_LIMIT) {
    // eslint-disable-next-line no-console
    console.warn("sms_blocked_recipient_limit", { to, count: recipientCount });
    return false;
  }
  if (dailyCount >= SMS_DAILY_LIMIT) {
    // eslint-disable-next-line no-console
    console.warn("sms_blocked_daily_limit", { count: dailyCount });
    return false;
  }
  return true;
}

async function checkEmailAllowed(to: string): Promise<boolean> {
  const [recipientCount, dailyCount] = await Promise.all([
    getRateLimitCount(`email:recipient:${to}`),
    getRateLimitCount(`email:day:${todayKey()}`),
  ]);
  if (recipientCount >= EMAIL_RECIPIENT_LIMIT) {
    // eslint-disable-next-line no-console
    console.warn("email_blocked_recipient_limit", { to, count: recipientCount });
    return false;
  }
  if (dailyCount >= EMAIL_DAILY_LIMIT) {
    // eslint-disable-next-line no-console
    console.warn("email_blocked_daily_limit", { count: dailyCount });
    return false;
  }
  return true;
}

// ---------------------------------------------------------------------------

async function sendEmail(to: string, subject: string, text: string, options?: { html?: string }) {
  if (!resend) return;
  // CRM-added leads can have no email.
  if (!to || !to.includes("@")) return;
  if (!isAdminAddress(to)) {
    const allowed = await checkEmailAllowed(to);
    if (!allowed) return;
  }
  await resend.emails.send({
    from: "PureLuxe <contact@pureluxebathrooms.co.uk>",
    to,
    replyTo: !isAdminAddress(to) && env.replyToEmail ? env.replyToEmail : undefined,
    subject,
    text,
    html: options?.html,
  });
  if (!isAdminAddress(to)) {
    await Promise.allSettled([
      incrementRateLimit(`email:recipient:${to}`),
      incrementRateLimit(`email:day:${todayKey()}`),
    ]);
  }
}

// Automatic answers to customer replies (see app/api/resend/inbound-email). Each one is
// sent in the same email thread and never changes a booking by itself.
export type CustomerReplyKind =
  | "manage" // asked to move or cancel, visit found: Reschedule / Cancel buttons
  | "visit_details" // asked about their visit, visit found: when it is + buttons
  | "already_booked" // wants to book but already has a visit: when it is + buttons
  | "ask_details" // no visit under this email: ask for the postcode and mobile they booked with
  | "no_visit_found" // still no upcoming visit after their details: offer to book
  | "book" // wants to book, no visit: booking button
  | "opted_out"; // asked us to stop: confirm

const SURVEYOR_LINE = `We've also passed your message to the team, so if you asked anything else we'll be in touch. You can reach Allan, our surveyor, on **${SURVEYOR_PHONE}**.`;

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] as string);
}

function bookButtonHtml(url: string): string {
  return `
    <table role="presentation" cellspacing="0" cellpadding="0" style="margin:18px 0 0 0;">
      <tr><td><a href="${url}" style="display:inline-block;background:#d5b36a;color:#171717;font-weight:700;padding:12px 22px;border-radius:8px;text-decoration:none;font-size:15px;">Book my free visit</a></td></tr>
    </table>`;
}

function customerReplyContent(p: {
  kind: CustomerReplyKind;
  hi: string;
  appointmentId?: string;
  when?: string;
  bookUrl?: string;
}): { paragraphs: string[]; action?: { html: string; text: string }; closing?: string } {
  const visitButtons = p.appointmentId
    ? { html: manageButtonsHtml(p.appointmentId), text: manageLinksText(p.appointmentId) }
    : undefined;
  const bookButton = p.bookUrl ? { html: bookButtonHtml(p.bookUrl), text: `Book my free visit: ${p.bookUrl}` } : undefined;
  switch (p.kind) {
    case "manage":
      return {
        paragraphs: [`${p.hi}, thanks for your message. You can move or cancel your visit on **${p.when}** in one tap below. It only takes a minute.`],
        action: visitButtons,
        closing: SURVEYOR_LINE,
      };
    case "visit_details":
      return {
        paragraphs: [`${p.hi}, thanks for your message. Your free home visit is booked for **${p.when}**. If you need to move or cancel it, you can do that in one tap below.`],
        action: visitButtons,
        closing: SURVEYOR_LINE,
      };
    case "already_booked":
      return {
        paragraphs: [`${p.hi}, thanks for getting in touch. Good news, you already have a free home visit booked for **${p.when}**. If that time no longer suits, you can change it in one tap below.`],
        action: visitButtons,
        closing: SURVEYOR_LINE,
      };
    case "ask_details":
      return {
        paragraphs: [
          `${p.hi}, thanks for your message. We couldn't find a booking under this email address. Could you reply with the postcode and mobile number you booked with? We'll find your visit straight away.`,
        ],
        closing: `We've also passed your message to the team. You can reach Allan, our surveyor, on **${SURVEYOR_PHONE}**.`,
      };
    case "no_visit_found":
      return {
        paragraphs: [
          `${p.hi}, thanks for getting back to us. We couldn't find an upcoming visit for those details. It may have already taken place or been cancelled.`,
          "If you'd like a new free home visit, you can book one in about a minute below.",
        ],
        action: bookButton,
        closing: `We've also passed your message to the team so we can check for you. You can reach Allan, our surveyor, on **${SURVEYOR_PHONE}**.`,
      };
    case "book":
      return {
        paragraphs: [`${p.hi}, thanks for getting in touch. You can book your free home visit in about a minute below and pick a time that suits you.`],
        action: bookButton,
        closing: SURVEYOR_LINE,
      };
    case "opted_out":
      return {
        paragraphs: [
          `${p.hi}, no problem at all. We've taken you off our follow-up list, so we won't send you any more reminders about booking a visit.`,
          "If you change your mind, just reply to this email.",
        ],
      };
  }
}

export async function sendCustomerReply(payload: {
  kind: CustomerReplyKind;
  to: string;
  firstName: string;
  subject: string;
  inReplyTo?: string;
  appointmentId?: string;
  when?: string;
  bookUrl?: string;
}): Promise<boolean> {
  if (!resend) return false;
  const allowed = await checkEmailAllowed(payload.to);
  if (!allowed) return false;
  const name = payload.firstName.trim();
  const content = customerReplyContent({
    kind: payload.kind,
    hi: name ? `Hi ${name}` : "Hi there",
    appointmentId: payload.appointmentId,
    when: payload.when,
    bookUrl: payload.bookUrl,
  });
  const plain = (s: string) => s.replace(/\*\*/g, "");
  const rich = (s: string) => escapeHtml(s).replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>");
  const text = [
    ...content.paragraphs.map(plain),
    ...(content.action ? [content.action.text] : []),
    ...(content.closing ? [plain(content.closing)] : []),
    "PureLuxe Bathrooms",
  ].join("\n\n");
  const html = emailShell(
    "Your PureLuxe visit",
    `
    ${content.paragraphs.map((s) => `<p style="margin:0 0 14px 0;color:#2f2f2f;line-height:1.6;">${rich(s)}</p>`).join("\n    ")}
    ${content.action ? content.action.html : ""}
    ${content.closing ? `<p style="margin:16px 0 0 0;color:#2f2f2f;line-height:1.6;">${rich(content.closing)}</p>` : ""}
    <p style="margin:16px 0 0 0;color:#2f2f2f;line-height:1.6;">PureLuxe Bathrooms</p>
  `,
  );
  const subject = /^re:/i.test(payload.subject) ? payload.subject : `Re: ${payload.subject || "Your PureLuxe visit"}`;
  await resend.emails.send({
    from: "PureLuxe <contact@pureluxebathrooms.co.uk>",
    to: payload.to,
    replyTo: env.replyToEmail || undefined,
    subject,
    text,
    html,
    headers: payload.inReplyTo ? { "In-Reply-To": payload.inReplyTo, References: payload.inReplyTo } : undefined,
  });
  await Promise.allSettled([
    incrementRateLimit(`email:recipient:${payload.to}`),
    incrementRateLimit(`email:day:${todayKey()}`),
  ]);
  return true;
}

// Returns true when the text went to Twilio, false when it was skipped (no Twilio set up or a rate limit).
async function sendSms(to: string, body: string): Promise<boolean> {
  if (!twilioClient || !env.twilioPhoneNumber) return false;
  const allowed = await checkSmsAllowed(to);
  if (!allowed) return false;
  await twilioClient.messages.create({
    from: env.twilioPhoneNumber,
    to,
    body,
  });
  await Promise.allSettled([
    incrementRateLimit(`sms:recipient:${to}`),
    incrementRateLimit(`sms:day:${todayKey()}`),
  ]);
  return true;
}

export function reminderSchedulingStub() {
  // Intended for Vercel Cron or queue integration.
  return { status: "not_implemented" as const };
}

type ReminderPayload = {
  appointmentId?: string;
  clientName: string;
  clientEmail: string;
  clientPhone: string;
  date: string;
  startTime: string;
  address: string;
};

function reminder24hHtml(payload: ReminderPayload): string {
  return emailShell(
    "Reminder: Your PureLuxe Visit Tomorrow",
    `
    <h2 style="margin:0 0 14px 0;color:#171717;font-size:24px;">Your quote visit is tomorrow</h2>
    <p style="margin:0 0 18px 0;color:#2f2f2f;line-height:1.6;">Hi ${payload.clientName}, just a reminder that Allan, our surveyor, will be visiting you tomorrow.</p>
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border:1px solid #ece3d0;border-radius:10px;background:#fffcf6;">
      <tr><td style="padding:14px 16px;">
        <p style="margin:0 0 8px 0;"><strong>Date:</strong> ${payload.date}</p>
        <p style="margin:0 0 8px 0;"><strong>Time:</strong> ${payload.startTime}</p>
        <p style="margin:0;"><strong>Address:</strong> ${payload.address}</p>
      </td></tr>
    </table>
    ${payload.appointmentId
      ? `<p style="margin:16px 0 0 0;color:#2f2f2f;line-height:1.6;">Allan's number is <strong>${SURVEYOR_PHONE}</strong> if you need to reach him. Can't make it? Reschedule or cancel below.</p>${manageButtonsHtml(payload.appointmentId)}`
      : `<p style="margin:16px 0 0 0;color:#2f2f2f;line-height:1.6;">Allan's number is <strong>${SURVEYOR_PHONE}</strong> if you need to reach him. Reply <strong>CA</strong> to cancel.</p>`}
  `,
  );
}

export async function sendReminder24h(payload: ReminderPayload) {
  const smsBody = `Your PureLuxe quote visit is tomorrow at ${payload.startTime}. Reply "YES" by 8am to confirm you'll be in.`;
  // Email can't handle a YES reply, so it keeps the fuller details + cancel option.
  const emailBody = payload.appointmentId
    ? `Reminder: your PureLuxe quote visit is tomorrow, ${payload.date} at ${payload.startTime}, ${payload.address}. Allan ${SURVEYOR_PHONE}.\n\n${manageLinksText(payload.appointmentId)}`
    : `Reminder: your PureLuxe quote visit is tomorrow, ${payload.date} at ${payload.startTime}, ${payload.address}. Allan ${SURVEYOR_PHONE}. Reply CA to cancel.`;
  await Promise.allSettled([
    sendSms(payload.clientPhone, smsBody),
    sendEmail(payload.clientEmail, "Reminder: Your PureLuxe Visit Tomorrow", emailBody, {
      html: reminder24hHtml(payload),
    }),
  ]);
}

/** @deprecated use sendReminder24h */
export async function sendReminder24hSms(payload: Pick<ReminderPayload, "clientPhone" | "date" | "startTime" | "address">) {
  const body = `Reminder: your PureLuxe quote visit is tomorrow, ${payload.date} at ${payload.startTime}, ${payload.address}. Allan ${SURVEYOR_PHONE}. Reply CA to cancel.`;
  await sendSms(payload.clientPhone, body);
}

type AbandonedLeadPayload = {
  clientName: string;
  clientPhone: string;
  clientEmail: string;
  resumeLink: string;
};

function abandonedLeadHtml(payload: AbandonedLeadPayload): string {
  return emailShell(
    "Complete your PureLuxe booking",
    `
    <h2 style="margin:0 0 14px 0;color:#171717;font-size:24px;">You're almost there!</h2>
    <p style="margin:0 0 18px 0;color:#2f2f2f;line-height:1.6;">Hi ${payload.clientName}, you were very close to booking your free PureLuxe quote visit.</p>
    <p style="margin:0 0 24px 0;color:#2f2f2f;line-height:1.6;">Click the button below to pick your preferred time — it only takes a moment.</p>
    <a href="${payload.resumeLink}" style="display:inline-block;background:#d5b36a;color:#171717;font-weight:700;padding:14px 28px;border-radius:8px;text-decoration:none;font-size:15px;">Complete My Booking</a>
  `,
  );
}

export async function sendAbandonedLeadFollowUp(payload: AbandonedLeadPayload) {
  const smsBody = `Hi ${payload.clientName}, you're almost booked for your free PureLuxe quote visit. Finish here: ${payload.resumeLink}`;
  await Promise.allSettled([
    sendSms(payload.clientPhone, smsBody),
    sendEmail(payload.clientEmail, "Complete your PureLuxe booking", smsBody, {
      html: abandonedLeadHtml(payload),
    }),
  ]);
}

export async function sendAbandonedLeadSms(payload: AbandonedLeadPayload) {
  const body = `Hi ${payload.clientName}, you're almost booked for your free PureLuxe quote visit. Finish here: ${payload.resumeLink}`;
  await sendSms(payload.clientPhone, body);
}

export async function sendQualificationSms(payload: {
  clientName: string;
  clientPhone: string;
  clientEmail?: string;
  bookingLink: string;
}) {
  const body = `Your free PureLuxe bathroom consultation is ready to book. Pick a time that suits you: ${payload.bookingLink}`;
  const htmlBody = emailShell(
    "Your PureLuxe Booking Slots Are Ready",
    `
    <h2 style="margin:0 0 14px 0;color:#171717;font-size:24px;">Slots are available for you</h2>
    <p style="margin:0 0 18px 0;color:#2f2f2f;line-height:1.6;">Hi ${payload.clientName}, we'd love to visit you for your free PureLuxe Bathroom consultation. Click below to pick a time that suits you.</p>
    <a href="${payload.bookingLink}" style="display:inline-block;background:#d5b36a;color:#171717;font-weight:700;padding:14px 28px;border-radius:8px;text-decoration:none;font-size:15px;">Book My Free Visit</a>
    <p style="margin:16px 0 0 0;color:#5f5a4f;font-size:13px;">Or copy this link: ${payload.bookingLink}</p>
  `,
  );
  await Promise.allSettled([
    sendSms(payload.clientPhone, body),
    ...(payload.clientEmail ? [sendEmail(payload.clientEmail, "Your PureLuxe Booking Slots Are Ready", body, { html: htmlBody })] : []),
  ]);
}

// One-tap texts from the CRM lead card (18 Nov 2026). Fixed wording that needs no reply,
// each with the funnel booking page prefilled (name, phone, email, postcode).
export const LEAD_SMS_TEMPLATES = ["missed_call", "as_discussed"] as const;
export type LeadSmsTemplate = (typeof LEAD_SMS_TEMPLATES)[number];

export function leadBookingLink(p: { clientName: string; clientPhone: string; clientEmail?: string; postcode?: string }): string {
  const params = new URLSearchParams({
    name: p.clientName,
    phone: p.clientPhone,
    qualified: "1",
    ...(p.clientEmail ? { email: p.clientEmail } : {}),
    ...(p.postcode ? { address: p.postcode } : {}),
  });
  return `${env.funnelBaseUrl}/book?${params.toString()}`;
}

export function leadSmsBody(template: LeadSmsTemplate, clientName: string, bookingLink: string): string {
  const first = (clientName.trim().split(/\s+/)[0] || "").replace(/[^A-Za-z'-]/g, "");
  const hi = first ? `Hi ${first}` : "Hi";
  if (template === "missed_call") {
    return `${hi}, it's PureLuxe Bathrooms. Sorry we missed you. Book your free bathroom visit at a time that suits you here, your details are already filled in: ${bookingLink}`;
  }
  return `${hi}, thanks for your time on the phone. As promised, here's the link to book your free PureLuxe bathroom visit, your details are already filled in: ${bookingLink}`;
}

export async function sendLeadTemplateSms(payload: {
  template: LeadSmsTemplate;
  clientName: string;
  clientPhone: string;
  clientEmail?: string;
  postcode?: string;
}): Promise<boolean> {
  const link = leadBookingLink(payload);
  return sendSms(payload.clientPhone, leadSmsBody(payload.template, payload.clientName, link));
}

export async function sendRescheduleInvite(
  payload: { clientName: string; clientEmail: string; clientPhone: string; address?: string },
  options?: { sendSms?: boolean },
) {
  const bookingLink = rebookLink(payload);
  const smsBody = `Rebook your PureLuxe visit here (details already saved): ${bookingLink}`;
  const htmlBody = emailShell(
    "Rebook Your PureLuxe Visit",
    `
    <h2 style="margin:0 0 14px 0;color:#171717;font-size:24px;">Rebook at a time that suits you</h2>
    <p style="margin:0 0 18px 0;color:#2f2f2f;line-height:1.6;">Hi ${payload.clientName}, your appointment has been cancelled. If you'd like to rebook, click below — your details are already saved.</p>
    <a href="${bookingLink}" style="display:inline-block;background:#d5b36a;color:#171717;font-weight:700;padding:14px 28px;border-radius:8px;text-decoration:none;font-size:15px;">Rebook My Visit</a>
    <p style="margin:16px 0 0 0;color:#5f5a4f;font-size:13px;">Or copy this link: ${bookingLink}</p>
  `,
  );
  const sendSmsEnabled = options?.sendSms ?? true;
  await Promise.allSettled([
    ...(sendSmsEnabled ? [sendSms(payload.clientPhone, smsBody)] : []),
    sendEmail(payload.clientEmail, "Rebook Your PureLuxe Visit", smsBody, { html: htmlBody }),
  ]);
}
