-- Lead change log (3 Dec 2026).
-- Every booking is logged as it was first made, then every move, cancel, address change,
-- customer confirmation and reminder, whatever made it: the booking page, a customer text,
-- the CRM, or someone dragging the visit in the PureLuxe Google calendar.
-- The CRM also writes a row here for every field it changes in Airtable (with who did it).
-- Only the service key can read or write (RLS on, no policies). Nothing in the app edits or deletes rows.

create table if not exists public.lead_events (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  phone_key text,              -- last 10 digits of the phone
  email text,                  -- lowercased
  airtable_record_id text,
  appointment_id uuid,
  lead_name text,
  event text not null,         -- visit_booked, visit_rebooked, visit_moved, visit_cancelled, visit_status, address_changed, visit_confirmed, reminder_sent, visit_deleted, crm_change, crm_lead_added, crm_book_override, crm_block, logging_started
  source text not null,        -- booking_page, pureluxe_calendar, booking_calendar, customer_text, crm, system
  actor text,                  -- CRM: the name picked on that phone (Tomasz / Allan / ...) or 'Ignitified'
  summary text,
  before jsonb,
  after jsonb
);
create index if not exists lead_events_phone_idx on public.lead_events (phone_key, at);
create index if not exists lead_events_record_idx on public.lead_events (airtable_record_id, at);
create index if not exists lead_events_email_idx on public.lead_events (email, at);
create index if not exists lead_events_appt_idx on public.lead_events (appointment_id, at);
alter table public.lead_events enable row level security;

create or replace function public.lead_events_phone_key(p text) returns text
language sql immutable set search_path = '' as $$
  select nullif(right(regexp_replace(coalesce(p, ''), '\D', '', 'g'), 10), '')
$$;

create or replace function public.log_appointment_change() returns trigger
language plpgsql set search_path = public as $$
declare
  prev record;
  src text;
  cal_touched boolean := false;
  slot_old jsonb;
  slot_new jsonb;
begin
  -- Never let logging break a booking: any error here is only a warning.
  begin
    if tg_op = 'INSERT' then
      slot_new := jsonb_build_object('date', new.date, 'start_time', to_char(new.start_time, 'HH24:MI'), 'end_time', to_char(new.end_time, 'HH24:MI'),
        'status', new.status, 'address', new.address, 'readiness', new.readiness_level, 'reschedule_count', coalesce(new.reschedule_count, 0),
        'created_at', new.created_at);
      if coalesce(new.reschedule_count, 0) > 0 then
        -- A rebooking over an upcoming visit: /api/book cancels the old one first, then inserts this.
        select a.id, a.date, a.start_time into prev
        from appointments a
        where a.id <> new.id and a.status = 'cancelled'
          and public.lead_events_phone_key(a.client_phone) = public.lead_events_phone_key(new.client_phone)
        order by a.created_at desc limit 1;
        if prev.id is not null then
          update lead_events set event = 'visit_cancelled_for_rebooking',
            summary = 'Old slot released for a rebooking'
          where appointment_id = prev.id and event = 'visit_cancelled' and at > now() - interval '15 minutes';
        end if;
        insert into lead_events (phone_key, email, appointment_id, lead_name, event, source, summary, before, after)
        values (public.lead_events_phone_key(new.client_phone), lower(new.client_email), new.id, new.client_name, 'visit_rebooked', 'booking_page',
          'Visit rebooked', case when prev.id is not null then jsonb_build_object('date', prev.date, 'start_time', to_char(prev.start_time, 'HH24:MI'), 'appointment_id', prev.id) end, slot_new);
      else
        insert into lead_events (phone_key, email, appointment_id, lead_name, event, source, summary, after)
        values (public.lead_events_phone_key(new.client_phone), lower(new.client_email), new.id, new.client_name, 'visit_booked', 'booking_page',
          'Visit booked (original slot)', slot_new);
      end if;

    elsif tg_op = 'UPDATE' then
      -- The calendar sync always stamps calendar_last_checked_at in the same update as the change it copies.
      cal_touched := new.calendar_last_checked_at is distinct from old.calendar_last_checked_at;

      if (new.date, new.start_time, new.end_time) is distinct from (old.date, old.start_time, old.end_time) then
        -- PureLuxe (surveyor) calendar move: sync writes state in_sync. Self-booking calendar move: out_of_sync.
        src := case when not cal_touched then 'booking_page'
                    when new.calendar_sync_state = 'in_sync' then 'pureluxe_calendar'
                    else 'booking_calendar' end;
        slot_old := jsonb_build_object('date', old.date, 'start_time', to_char(old.start_time, 'HH24:MI'), 'end_time', to_char(old.end_time, 'HH24:MI'));
        slot_new := jsonb_build_object('date', new.date, 'start_time', to_char(new.start_time, 'HH24:MI'), 'end_time', to_char(new.end_time, 'HH24:MI'));
        insert into lead_events (phone_key, email, appointment_id, lead_name, event, source, summary, before, after)
        values (public.lead_events_phone_key(new.client_phone), lower(new.client_email), new.id, new.client_name, 'visit_moved', src,
          case src when 'pureluxe_calendar' then 'Visit moved in the PureLuxe calendar'
                   when 'booking_calendar' then 'Visit moved in the booking calendar'
                   else 'Visit moved' end, slot_old, slot_new);
      end if;

      if new.status is distinct from old.status then
        src := case when cal_touched then 'pureluxe_calendar' else 'booking_page' end;
        insert into lead_events (phone_key, email, appointment_id, lead_name, event, source, summary, before, after)
        values (public.lead_events_phone_key(new.client_phone), lower(new.client_email), new.id, new.client_name,
          case when new.status = 'cancelled' then 'visit_cancelled' else 'visit_status' end, src,
          case when new.status = 'cancelled' and cal_touched then 'Visit deleted from the PureLuxe calendar'
               when new.status = 'cancelled' then 'Visit cancelled'
               else 'Visit marked ' || new.status end,
          jsonb_build_object('status', old.status, 'date', old.date, 'start_time', to_char(old.start_time, 'HH24:MI')),
          jsonb_build_object('status', new.status, 'date', new.date, 'start_time', to_char(new.start_time, 'HH24:MI')));
      end if;

      if new.address is distinct from old.address then
        insert into lead_events (phone_key, email, appointment_id, lead_name, event, source, summary, before, after)
        values (public.lead_events_phone_key(new.client_phone), lower(new.client_email), new.id, new.client_name, 'address_changed', 'booking_page',
          'Visit address changed', jsonb_build_object('address', old.address), jsonb_build_object('address', new.address));
      end if;

      if new.confirmed_at is not null and old.confirmed_at is null then
        insert into lead_events (phone_key, email, appointment_id, lead_name, event, source, summary, after)
        values (public.lead_events_phone_key(new.client_phone), lower(new.client_email), new.id, new.client_name, 'visit_confirmed', 'customer_text',
          'Customer confirmed the visit', jsonb_build_object('date', new.date, 'start_time', to_char(new.start_time, 'HH24:MI')));
      end if;

      if new.reminder_24h_sent_at is not null and old.reminder_24h_sent_at is null then
        insert into lead_events (phone_key, email, appointment_id, lead_name, event, source, summary, after)
        values (public.lead_events_phone_key(new.client_phone), lower(new.client_email), new.id, new.client_name, 'reminder_sent', 'system',
          'Reminder text sent', jsonb_build_object('date', new.date, 'start_time', to_char(new.start_time, 'HH24:MI')));
      end if;

    elsif tg_op = 'DELETE' then
      insert into lead_events (phone_key, email, appointment_id, lead_name, event, source, summary, before)
      values (public.lead_events_phone_key(old.client_phone), lower(old.client_email), old.id, old.client_name, 'visit_deleted', 'system',
        'Visit row deleted from the database', jsonb_build_object('date', old.date, 'start_time', to_char(old.start_time, 'HH24:MI'), 'status', old.status));
    end if;
  exception when others then
    raise warning 'log_appointment_change failed: %', sqlerrm;
  end;
  return coalesce(new, old);
end $$;

drop trigger if exists appointments_change_log on public.appointments;
create trigger appointments_change_log
  after insert or update or delete on public.appointments
  for each row execute function public.log_appointment_change();

-- Starting point: every upcoming visit as it stands when logging began, plus the booking moment
-- of every past appointment row (slot shown is the last one we have for it, not necessarily the first).
insert into public.lead_events (at, phone_key, email, appointment_id, lead_name, event, source, summary, after)
select a.created_at, public.lead_events_phone_key(a.client_phone), lower(a.client_email), a.id, a.client_name, 'visit_booked', 'system',
  'Visit booked (from records before logging began: slot shown is the latest known)',
  jsonb_build_object('date', a.date, 'start_time', to_char(a.start_time, 'HH24:MI'), 'end_time', to_char(a.end_time, 'HH24:MI'),
    'status', a.status, 'reschedule_count', coalesce(a.reschedule_count, 0), 'backfill', true)
from public.appointments a
where not exists (select 1 from public.lead_events e where e.appointment_id = a.id);
