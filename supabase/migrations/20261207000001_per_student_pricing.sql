-- Plans can be priced per student (with a monthly minimum per school) instead of one price per size band.
alter table public.subscription_plans
  add column if not exists per_student boolean not null default false,
  add column if not exists min_monthly numeric(12, 2) not null default 0 check (min_monthly >= 0);

comment on column public.subscription_plans.per_student is 'monthly_price is per student per month; the school pays max(monthly_price × students, min_monthly).';

-- TapIn's launch prices (Dec 2026). Changed later on Platform → Pricing.
-- Standard plans: one monthly price per school, by size, with every feature. Signature: the premium service,
-- per student with a high minimum (about 1.5× the standard price at every size). Over 2,500 students: a quote.
create temporary table tapin_plans (id uuid, name text, min_students int, max_students int, price numeric, per_student boolean, min_monthly numeric, sort int, features text[]) on commit drop;
insert into tapin_plans values
  ('00151f29-1c04-4c0c-bab6-4451a4d65641', 'Starter', 0, 300, 350000, false, 0, 1,
    array['Every feature: gate attendance, WhatsApp alerts, safe pickup', 'WhatsApp assistant for parents', 'Staff check-in, lessons and reports', 'Emergency roll call', 'Support by WhatsApp and phone']),
  ('dd71a61b-1fda-4638-973d-9e2ccb18cd8b', 'Standard', 301, 600, 550000, false, 0, 2,
    array['Every feature: gate attendance, WhatsApp alerts, safe pickup', 'WhatsApp assistant for parents', 'Staff check-in, lessons and reports', 'Emergency roll call', 'Support by WhatsApp and phone']),
  ('6a90dbf1-8f21-4de9-8f26-0552400052a8', 'Plus', 601, 1000, 850000, false, 0, 3,
    array['Every feature: gate attendance, WhatsApp alerts, safe pickup', 'WhatsApp assistant for parents', 'Staff check-in, lessons and reports', 'Emergency roll call', 'Support by WhatsApp and phone']),
  (null, 'Large', 1001, 1500, 1200000, false, 0, 4,
    array['Every feature: gate attendance, WhatsApp alerts, safe pickup', 'WhatsApp assistant for parents', 'Staff check-in, lessons and reports', 'Emergency roll call', 'Support by WhatsApp and phone']),
  (null, 'Campus', 1501, 2500, 1800000, false, 0, 5,
    array['Every feature: gate attendance, WhatsApp alerts, safe pickup', 'WhatsApp assistant for parents', 'Staff check-in, lessons and reports', 'Emergency roll call', 'Priority support']),
  (null, 'Signature', 1, null, 1500, true, 850000, 6,
    array['Everything in the standard plans', 'Cards and wristbands in your school colours', 'A TapIn staff member at your gate for the first 2 weeks', 'Same-day support and a dedicated account manager', 'Termly attendance review with the proprietor']);

update public.subscription_plans p set name = t.name, min_students = t.min_students, max_students = t.max_students,
  monthly_price = t.price, per_student = t.per_student, min_monthly = t.min_monthly, features = t.features,
  tier = 'premium', audience = 'school', active = true, sort = t.sort, updated_at = now()
from tapin_plans t where t.id is not null and p.id = t.id;

insert into public.subscription_plans (name, min_students, max_students, monthly_price, per_student, min_monthly, features, tier, audience, active, sort)
select t.name, t.min_students, t.max_students, t.price, t.per_student, t.min_monthly, t.features, 'premium', 'school', true, t.sort
from tapin_plans t where t.id is null and not exists (select 1 from public.subscription_plans p where p.name = t.name and p.audience = 'school');

-- One-time items.
create temporary table tapin_items (id uuid, name text, description text, unit text, price numeric, sort int) on commit drop;
insert into tapin_items values
  ('43b9dad9-37db-4278-9ded-dfed75bdabd7', 'Kiosk (first gate)', 'NFC tablet, stand and speaker, installation, staff training and student import', 'per kiosk', 1500000, 1),
  (null, 'Extra kiosk', 'Another kiosk at a second gate or entrance', 'per kiosk', 1300000, 2),
  ('0252f85c-32a2-484a-99c5-bb0b1fcdbf33', 'Photo ID card with NFC chip', 'Printed student or staff ID card', 'per card', 5000, 3),
  ('9b75eabe-f524-450a-baa5-f46fc377a321', 'NFC wristband or watch', 'For nursery and primary pupils: waterproof, hard to lose', 'per child', 9000, 4),
  ('2bbc1ae4-4637-4d28-9494-3eeff028b2cc', 'Replacement card', 'A new card for one that was lost or damaged', 'per card', 6000, 5),
  ('e8cbdbeb-823a-41f4-a4cd-202266a4de9a', 'Replacement wristband or watch', 'A new one for one that was lost or damaged', 'per child', 10000, 6),
  (null, 'Parent pickup card', 'For a parent or guardian who collects children', 'per card', 5000, 7);

update public.price_items i set name = t.name, description = t.description, unit = t.unit, unit_price = t.price, active = true, sort = t.sort, updated_at = now()
from tapin_items t where t.id is not null and i.id = t.id;

insert into public.price_items (name, description, unit, unit_price, active, sort)
select t.name, t.description, t.unit, t.price, true, t.sort
from tapin_items t where t.id is null and not exists (select 1 from public.price_items i where i.name = t.name);

-- Yearly payment: 1 month free (about 8% off).
update public.platform_settings set annual_free_months = 1 where id = true;
