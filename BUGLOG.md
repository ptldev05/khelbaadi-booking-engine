# Bug log

| # | Complaint(s) | Symptom (what people saw) | Root cause (file, function, why it was wrong) | Fix | Test that proves it |
| --- | --- | --- | --- | --- | --- |
| 1 | C1, C8 | Two customers could hold the same slot; repeated confirmation could create a second booking reference. | `src/holds.js`, `createHold()` checked `holds` and inserted later without a database-enforced claim. `confirmHold()` always generated a new reference and inserted another booking. | Added migration `002_unique_live_slot.sql` with a primary-key slot claim table and unique booking-per-hold index. The check and claim now happen in one `BEGIN IMMEDIATE` transaction with no `await` between them. Confirmation returns the existing booking for an already-confirmed hold. | `test/holds.test.js`: “twenty people press Hold on the same slot at the same moment: exactly one wins”; “confirming twice returns the same booking (safe to retry)”. |
| 2 | C2 | The 11 pm Saturday slot was missing at Vijay Nagar. | `src/slots.js`, `openHours()` used the normal `closes` value and ignored the venue's `lateClose` days and time. | Use `lateClose.closes` on the configured weekdays (Friday and Saturday), preserving normal closing hours on other days. | `test/slots.test.js`: “VN-C1 on a Saturday also has the late 23:00 slot”; `test/my-rules.test.js`: “venue rule opens Vijay Nagar 23:00 on Friday but not Thursday”. |
| 3 | C3 | Thursday 5 pm box-cricket bookings were charged the off-peak price (₹800) instead of peak (₹1,400). | `src/pricing.js`, `priceFor()` used `hour > 17`, which left the 17:00 start hour in off-peak pricing. | Changed the peak boundary to `hour >= 17`. | `test/pricing.test.js`: “weekday box cricket: off-peak before 17:00, peak from 17:00”. |
| 4 | C4 | Weekend and special-date surcharges were inconsistent on a server outside India; the finals date surcharge was missed. | `src/pricing.js`, `priceFor()` used `new Date(date).getDay()` (host-local date interpretation) and checked `special.dates` as strings although the JSON stores objects with a `date` property. | Use the time-zone-independent `weekdayOf()` helper and compare each special-date object's `.date` value. The weekend/special-date condition adds the surcharge once. | `test/pricing.test.js`: “a Monday is not a weekend”, “Saturday adds Rs 200 to every slot”, “a special date on a weekday adds Rs 200”, and “a special date that is also a weekend adds Rs 200 only once”. |
| 5 | C5 | A valid Indian number entered with +91, spaces or hyphens was rejected. | `src/phone.js`, `normalisePhone()` removed spaces only and accepted only an already-normalized 10-digit value. | Remove spaces and hyphens, then strip a leading +91, 91 (when 12 digits), or 0 (when 11 digits); validate and store the remaining 10 digits. | `test/holds.test.js`: “one phone number may hold at most 2 slots at a time, however it is written”; `test/my-rules.test.js`: “phone rule accepts +91, 12-digit 91 and leading-zero forms”. |
| 6 | C6, C7 | Expired holds continued to appear as held and continued to count against the customer's two-hold limit. | `src/slots.js`, `gridFor()` selected every active hold without checking `expires_at`; `src/holds.js`, `createHold()` counted all active rows regardless of expiry. | Filter active holds by `expires_at > now` in the grid and phone-limit query. Remove an expired hold's database claim transactionally when a replacement hold is created, while retaining its original status so a later confirmation correctly reports expiry. | `test/holds.test.js`: “when a hold expires, the slot is free again”; `test/my-rules.test.js`: “expired holds no longer count toward the two-hold phone limit”. |
| 7 | C8 | A hold could be confirmed after its 10-minute expiry. | `src/holds.js`, `confirmHold()` did not check `expires_at` before creating the booking. | Check `now >= expires_at` before confirmation and return `410 HOLD_EXPIRED`. | `test/holds.test.js`: “confirming at or after expiry gives 410 HOLD_EXPIRED”. |
| 8 | C9 | The page displayed ₹1,60,000 for a ₹1,600 football booking. | `public/format.js`, `formatRupees()` displayed the paise integer as if it were rupees and used Western digit grouping. | Divide paise by 100, show any non-zero paise fraction, and format rupees with Indian grouping (`en-IN`). | `test/format.test.js`: “paise are shown as rupees”, “large amounts use Indian grouping (lakh and crore)”, and “paise are shown only when they are not zero”. |
| 9 | C10 | Slots that had already started could still appear free and be held when the server ran outside India. | `src/slots.js`, `slotStartMs()` constructed a date-time without an offset, so JavaScript interpreted it in the machine's local time zone. | Build the slot instant with the existing IST helper `istMs(date, hour)` so comparisons always use IST. | `test/holds.test.js`: “a slot that starts in less than 60 minutes cannot be held”; `test/slots.test.js`: “slots that start in less than 60 minutes show as closed”. |
| 10 | C6, C8 | Releasing a hold did not explicitly remove the database-level slot claim. | `src/holds.js`, `releaseHold()` only changed the hold status; the new claim table also needs to be kept in sync. | Release the hold and delete its claim in one SQLite transaction. Releasing an already released hold remains safe. | `test/holds.test.js`: “a released hold cannot be confirmed”; `test/my-rules.test.js`: “release rule allows releasing the same hold twice”. |

## The migration I added

`db/migrations/002_unique_live_slot.sql` creates `slot_claims`, whose `slot_id` is the primary key and whose `hold_id` is unique. A slot can therefore have only one current claim, even when concurrent requests or multiple server processes share the database. The migration also creates a unique index on `bookings(hold_id)` so one hold cannot create multiple bookings. A JavaScript check alone is not sufficient because two requests can both pass the check before either inserts; the database constraint is the final authority. `001_create_tables.sql` was not changed.

## Test results

- Before fixes: 39 provided tests, 17 failed and 22 passed.
- After fixes: 45 tests total (39 provided + 6 added), 0 failed and 45 passed.

## Replay results

- Self-check day 2026-11-28: `Every response matches what was expected.` Fingerprint: `43ce276db1`.
- Proof day 2026-12-05:

```text
Khelbaadi replay 2026-12-05
requests 499
hold 201 146
hold 400 INVALID_INPUT 5
hold 400 INVALID_PHONE 10
hold 404 NO_SUCH_SLOT 33
hold 409 HOLD_LIMIT 5
hold 409 SLOT_TAKEN 41
hold 422 TOO_FAR 7
hold 422 TOO_SOON 38
confirm 200 109
confirm 409 HOLD_RELEASED 2
confirm 410 HOLD_EXPIRED 19
release 204 14
grid 200 70
grid digest acaca68a
bookings 98
booked value ₹1,32,200
fingerprint c81cc53bd3
```

## One thing I learned

A booking rule should be enforced at the layer that can guarantee it under concurrency. JavaScript validation makes the user experience clearer, but a database constraint and transaction protect the data when requests overlap. I also learned to use explicit IST conversion for business dates rather than relying on the server computer's time zone.
