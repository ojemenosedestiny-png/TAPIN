-- TapIn School OS, part 2: new role names. On its own because Postgres can't use a new value in the transaction
-- that adds it. Director works now; the others can't be given to anyone until their module is built (next migration).
alter type public.user_role add value if not exists 'director';
alter type public.user_role add value if not exists 'accountant';
alter type public.user_role add value if not exists 'transport';
alter type public.user_role add value if not exists 'cashier';
alter type public.user_role add value if not exists 'student';
