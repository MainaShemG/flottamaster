# FlottaMaster Pro – Database (Supabase) scripts

This folder contains every SQL script used to build the FlottaMaster Pro database in Supabase.
Anyone can use these files to rebuild the database from scratch, or to understand how it works.

The web page (`index.html` in the main folder) talks to this database. The database does the
important work: it checks PINs, keeps each company's data separate, and records manager changes.


## 1. The files and their order

Run the files **in this order**. Each one depends on the ones before it.

| Order | File | What it does |
|---|---|---|
| 1 | `01_main.sql` | Creates the tables (companies, admins, drivers, vehicles, shifts, driver sessions), the security rules, and the functions for the driver terminal and the manager. |
| 2 | `02_editlogbook.sql` | Adds logbook editing and deleting by managers, with a required reason, and the change log (`shift_changes` table). |
| 3 | `03_admin_permissions.sql` | Lets logged-in managers read and change their own company's data. Without it, the manager dashboard shows "permission denied". |
| 4 | `04_log_changes_only.sql` | Makes sure only manager edits/deletes are written to the change log, not normal driver start/close actions. |
| 5 | 05_company_signup.sql | Lets each manager account own only one company (used by sign-up). |
| 6 | 06_photos.sql | Odometer photos as evidence: private storage bucket, one-time upload tickets, photo required at shift start and close. |
| 7 | 07_odometer_sync.sql | Vehicle odometer follows the latest logbook entry (start, close, edit, delete). |

Important:
- Run each file **only once** on a project. File 01 will fail if the tables already exist.
- File 03 must run **after** file 02, because it refers to the `shift_changes` table.


## 2. How to set up a new Supabase project from scratch

1. Create a new project at supabase.com.
2. In the left sidebar, open **SQL Editor** (the `>_` icon).
3. Click **+** (new query), paste the contents of `01_main.sql`, click **Run**.
   You should see "Success. No rows returned".
4. Repeat step 3 for `02_editlogbook.sql`, then `03_admin_permissions.sql`, then `04_log_changes_only.sql`.
5. Check the tables: click the **Table Editor** (grid icon). Under schema `public` you should see:
   `companies`, `company_admins`, `drivers`, `vehicles`, `shifts`, `driver_sessions`, `shift_changes`.
6. Create the first manager login: **Authentication → Users → Add user → Create new user**,
   enter email and password, tick **Auto Confirm User**.
7. Connect the web page: in **Project Settings → API Keys**, copy the **Project URL** and the
   **publishable key**, and put them at the top of the script in `index.html`
   (`SUPABASE_URL` and `SUPABASE_KEY`).


## 3. Optional: test data

Run this in a new query to create a test company (code `TEST01`), a test driver (PIN `1111`)
and a test vehicle. Replace the email with the manager email from step 6.

```sql
with c as (
  insert into companies (name, join_code) values ('Teszt Kft', 'TEST01') returning id
)
insert into company_admins (company_id, user_id, role)
select c.id, u.id, 'owner' from c, auth.users u
where u.email = 'YOUR-EMAIL@example.com';

insert into drivers (company_id, name, phone, pin_hash)
select id, 'Teszt Sofőr', '+36 30 000 0000', extensions.crypt('1111', extensions.gen_salt('bf'))
from companies where join_code = 'TEST01';

insert into vehicles (company_id, plate, type, model, odometer, fuel_card)
select id, 'ABC-123', 'Furgon', 'Ford Transit', 125000, 'MOL-1234'
from companies where join_code = 'TEST01';
```

Quick check (should return 1, 1, 1, 1):

```sql
select
  (select count(*) from companies)      as companies,
  (select count(*) from company_admins) as admins,
  (select count(*) from drivers)        as drivers,
  (select count(*) from vehicles)       as vehicles;
```

Driver login check (should return `"ok": true` and a token):

```sql
select driver_login('TEST01', (select id from drivers limit 1), '1111');
```


## 4. Rules for future changes

1. **Never edit a file that has already been run** on the live database.
   Instead, create a **new numbered file**, for example `05_company_signup.sql`.
2. Write a comment at the top of every new file saying what it does and when it was added.
3. Test new scripts on a **separate test project** first, never directly on the live one.
4. After running a script on the live database, save it here in GitHub **and** as a saved query in Supabase.
5. Update the table in section 1 of this README.


## 5. Security rules

- The **publishable key** may be in `index.html`. It is designed to be public.
- **Never** put the **secret / service_role key** in the web page, in GitHub, or in a chat.
- Driver PINs are stored only as hashes. Nobody, including the manager, can read them back.
  A manager can only issue a new PIN.
- Every table has Row Level Security switched on. Each manager sees only their own company.
- The change log (`shift_changes`) cannot be edited or deleted from the web page.


## 6. Error codes

The database returns short English error codes. The web page translates them into Hungarian or
English (the `E_...` entries in the translation list in `index.html`).
If you add a new error code in SQL, also add it to **both** the `hu` and `en` lists in `index.html`.

| Code | Meaning |
|---|---|
| `LOGIN_REQUIRED` | Manager is not logged in |
| `COMPANY_NAME_REQUIRED` | Company name is empty |
| `NOT_ALLOWED` | Not allowed for this company |
| `PIN_MUST_BE_4_DIGITS` | PIN is not exactly 4 digits |
| `SESSION_EXPIRED` | Driver must log in again |
| `UNKNOWN_DRIVER_OR_CODE` | Wrong driver or company code |
| `TOO_MANY_ATTEMPTS` | 5 wrong PINs, locked for 15 minutes |
| `WRONG_PIN` | Wrong PIN |
| `VEHICLE_NOT_FOUND` | Vehicle does not exist |
| `INVALID_START_KM` | Start km missing or negative |
| `DRIVER_HAS_OPEN_SHIFT` | Driver already has an open shift |
| `VEHICLE_IN_USE` | Vehicle already has an open shift |
| `NO_OPEN_SHIFT` | No open shift to close |
| `END_KM_LOWER_THAN_START` | End km is lower than start km |
| `REASON_REQUIRED` | Manager edit/delete without a reason |


## 7. Known points about the free Supabase plan

- Free projects pause after about 7 days of low activity. Resume from the Supabase dashboard.
- The free plan has no automatic backups. Export the logbook as CSV regularly, or upgrade to Pro.

## SUPABASE SETTINGS
URL Configuration: Site URL and Redirect URL = https://mainashemg.github.io/flottamaster/
Sign In / Providers: Allow new users to sign up = on, Confirm email = on
Emails → SMTP: Brevo, smtp-relay.brevo.com, port 587, sender mainashem5@gmail.com. The key is stored only in Supabase.
