# Privacy and compliance operating procedures

> **Not legal or tax advice.** These are operating procedures that implement the SOP §12 / PRD §9.2–9.3 / TSD §14.3 checklist. The gym owner must confirm with an Indian lawyer which provisions of the Digital Personal Data Protection Act, 2023 and the DPDP Rules, 2025 are in force on the launch date (commencement is phased), and with the gym's CA for GST and record retention. Replace every *[owner to confirm]* item before go-live.

## 1. Roles

| Role | Who | Responsibility |
|---|---|---|
| Data owner (Data Fiduciary) | Gym owner | Approves notice, consent wording, retention, vendors; final decision on requests. |
| Privacy contact / grievance officer | *[owner to confirm — name, phone, email]* | Receives and tracks requests; shown in the privacy notice and member Support screen. |
| Technical support | Developer / support vendor | Executes data exports/deletions, incident containment, backups. |
| Staff | Front desk | Passes any request to the privacy contact the same day. Never handles deletions directly. |

## 2. What we collect and why (data minimisation)

| Data | Purpose | Who can see |
|---|---|---|
| Name, member ID, mobile, email, DOB/age, emergency contact | Membership, contact, safety | Admin; staff (contact/status only) ; member (own) |
| Address, photo | Optional, only if needed | Admin; staff (photo for identification) |
| Health declaration | Safe participation only | Owner + staff with explicit health permission; member (own). Every view is logged. |
| Memberships, payments, invoices | Billing, legal records | Admin (+ staff with payment permission); member (own) |
| Communication consent and logs | Lawful messaging, proof of consent/opt-out | Admin; member (own preferences) |
| Staff attendance | Payroll/operations | Admin; staff (own) |

Never collect: card numbers, CVV, UPI PIN, Aadhaar number, medical reports (unless the owner approves a specific need), workout/diet/wearable data.

Health content never appears in attendance lists, invoices, reminders/WhatsApp/email, exports or application logs.

## 3. Privacy notice and consent

- Shown at registration (version recorded with timestamp) and available any time in the member app.
- Consents are recorded **separately**: service messages, payment reminders, marketing/rejoining, per channel. Defaults are **off**; staff must not tick on the member's behalf.
- When the notice wording changes, bump its version; members see the new version on next login *[owner to confirm whether re-acknowledgement is required]*.

## 4. Handling privacy requests (DPDP rights)

Requests arrive via member app **Support → Privacy request**, at the desk, or by email. All are logged in **Admin → Privacy requests** (types: access, correction, deletion, consent withdrawal, grievance, other) with a due date.

**Target response time:** *[owner to confirm — set per applicable Rules; until confirmed, aim to acknowledge within 2 working days and close within 30 days]*.

| Step | Action |
|---|---|
| 1. Log | Create/confirm the request record. Front-desk requests: admin records with source "front desk". |
| 2. Verify identity | Requester must be the signed-in member, or present at the desk with ID. Do not act on phone calls alone. |
| 3. Assess | Owner decides; note legal/accounting reasons to retain (e.g. invoices). |
| 4. Act | See per-type actions below. |
| 5. Close | Set status *completed* or *rejected* with a resolution note; tell the member. Audit log keeps the trail. |

Per type:

- **Access** — export the member's profile, memberships, payments/invoices, consent records and (if requested) health declaration; deliver through the member app or in person, never to a third party.
- **Correction** — edit the field; the change is audited. Health declaration corrections create a new version (old version retained per policy).
- **Consent withdrawal** — switch off the channel/purpose in the member's preferences immediately. Pending messages for that purpose are suppressed by the scheduler. Withdrawal does not cancel the membership.
- **Deletion** — deactivate the account, delete optional data (photo, address, health declaration, notes) and anonymise contact fields where law allows. Financial records (invoices, receipts, payments) are retained for the period the CA advises; mark them as retained-for-legal-reason in the resolution note.
- **Grievance** — owner responds personally; record outcome. Inform the member of escalation options under applicable law *[lawyer to confirm wording]*.

## 5. Retention schedule *[owner/CA/lawyer to confirm every period]*

| Record | Proposed retention | After retention |
|---|---|---|
| Invoices, receipts, payments | As advised by CA (GST/Income-tax records, commonly ~8 years) | Archive then delete |
| Member profile (inactive) | X years after last membership ends | Anonymise |
| Health declaration | Until membership ends + X months, or earlier on request | Delete |
| Communication logs | X months | Delete |
| Audit log | X years | Delete |
| Staff attendance | As advised for labour/payroll | Delete |
| Backups | Per hosting plan retention | Auto-expire |

Run a quarterly retention review (owner + support) and record it.

## 6. Vendors (processors)

Supabase (hosting/DB/storage), Resend (email), WhatsApp Business provider, app stores, web host. For each: signed terms covering confidentiality, security, breach notification support, access and deletion/return of data at contract end; data region noted. *[owner to collect and file contracts]*

## 7. Messaging compliance

- WhatsApp: official WhatsApp Business Platform/provider only; approved templates; record opt-in; honour opt-out.
- SMS (if ever enabled): TRAI TCCCPR/DLT registration, headers and templates first.
- Email: verified sender domain; unsubscribe/opt-out honoured for marketing.
- Rejoining/offers are treated as **marketing** and need separate opt-in.

## 8. GST and invoices

GST stays **off** until the CA confirms applicability, rate, SAC and invoice format. Never show a fabricated GSTIN or tax. Finalised invoices are never edited; corrections use cancellation/adjustment with a reason.

## 9. Personal data breach

Follow [incident response](monitoring-and-incidents.md#incident-response). Breach-specific additions:

1. Record what data, how many people, when discovered, how.
2. Contain (revoke sessions/keys, disable affected function).
3. Owner + lawyer decide on notification to affected members and the Data Protection Board of India within the timeline required by the Rules in force *[lawyer to confirm]*.
4. Keep the incident record (facts, effects, remedial action) for the retention period.

## 10. Access reviews

Monthly: owner reviews staff list, roles and who has **health access** / **payment** / **export** permissions; deactivates leavers. Audit log is checked for health views and exports.
